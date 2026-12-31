import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { PlatformShopService } from "../src/services/platformShopService";
import { AdmobSsvService } from "../src/services/admobSsvService";
import type { SaveStore } from "../src/services/saveService";

function makeFakeSaveStore(ownedWeapons: string[] = ["basic"]): SaveStore {
  return {
    getPlayerSave: vi.fn(async () => ({
      schemaVersion: 1,
      revision: 1,
      updatedAt: "2026-12-30T00:00:00.000Z",
      data: {
        adventure: { stars: Array(60).fill(0), bestScore: 0 },
        swarm: { bestScore: 0 },
        arsenal: {
          coins: 100,
          ownedWeapons,
          equippedWeapon: "basic",
          upgradeRanks: { basic: 1 },
        },
        missions: { kills: 0, shots: 0, claimed: [] },
        daily: { day: 0, kills: 0, wins: 0, sprays: 0, claimed: [] },
        monetization: {
          removeAdsOwned: false,
          freeCoinsDay: 0,
          freeCoinsCount: 0,
        },
      },
    })),
    putPlayerSave: vi.fn(),
    deletePlayerSave: vi.fn(async () => true),
  };
}

function makeTestAuthMiddleware() {
  return (req: any, res: any, next: any) => {
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ")) {
      res.status(401).json({ error: "TOKEN_INVALID" });
      return;
    }
    req.oidcSub = "user-sub-123";
    req.accessToken = auth.slice("Bearer ".length).trim();
    next();
  };
}

function signSsvQuery(paramsWithoutSig: string, privateKey: crypto.KeyObject, keyId: number): string {
  const signer = crypto.createSign("sha256");
  signer.update(paramsWithoutSig);
  signer.end();
  const sig = signer
    .sign(privateKey)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${paramsWithoutSig}&signature=${encodeURIComponent(sig)}&key_id=${keyId}`;
}

describe("Platform shop & AdMob SSV endpoints", () => {
  it("purchases a weapon successfully using server-side deduct key", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://auth.togu.co.id/api/point-deduct");
      const headers = init?.headers as Record<string, string>;
      expect(headers["X-Point-Deduct-Key"]).toBe("secret-deduct-key");
      expect(headers["Authorization"]).toBe("Bearer my-access-token");
      const body = JSON.parse(String(init?.body));
      expect(body.amount).toBe(120);
      return new Response(
        JSON.stringify({ success: true, data: { point: 380 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const saveService = makeFakeSaveStore(["basic"]);
    const app = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "secret-deduct-key",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
      admobSsvService: new AdmobSsvService({ fetchImpl: fetchMock as unknown as typeof fetch }),
    });

    const res = await request(app)
      .post("/v1/mosquito-attack/shop/purchase-weapon")
      .set("Authorization", "Bearer my-access-token")
      .send({
        weaponKey: "power",
        requestId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      weaponKey: "power",
      chargedAmount: 120,
      remainingPoints: 380,
    });
  });

  it("rejects purchase when weapon is already owned without calling deduct", async () => {
    const fetchMock = vi.fn();
    const saveService = makeFakeSaveStore(["basic", "rapid"]);
    const app = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "secret-deduct-key",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
      admobSsvService: new AdmobSsvService(),
    });

    const res = await request(app)
      .post("/v1/mosquito-attack/shop/purchase-weapon")
      .set("Authorization", "Bearer my-access-token")
      .send({
        weaponKey: "rapid",
        requestId: "550e8400-e29b-41d4-a716-446655440001",
      });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("ALREADY_OWNED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps insufficient balance and unconfigured deduct key properly", async () => {
    const fetchInsufficient = vi.fn(async () =>
      new Response(
        JSON.stringify({ success: false, message: "Insufficient points" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      )
    );
    const saveService = makeFakeSaveStore(["basic"]);
    const appInsufficient = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "secret-deduct-key",
        fetchImpl: fetchInsufficient as unknown as typeof fetch,
      }),
      admobSsvService: new AdmobSsvService(),
    });

    const r1 = await request(appInsufficient)
      .post("/v1/mosquito-attack/shop/purchase-weapon")
      .set("Authorization", "Bearer tok")
      .send({
        weaponKey: "wide",
        requestId: "550e8400-e29b-41d4-a716-446655440002",
      });
    expect(r1.status).toBe(400);
    expect(r1.body.error).toBe("INSUFFICIENT_PLATFORM_COINS");

    const appUnconfigured = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "",
      }),
      admobSsvService: new AdmobSsvService(),
    });

    const r2 = await request(appUnconfigured)
      .post("/v1/mosquito-attack/shop/purchase-weapon")
      .set("Authorization", "Bearer tok")
      .send({
        weaponKey: "rapid",
        requestId: "550e8400-e29b-41d4-a716-446655440003",
      });
    expect(r2.status).toBe(503);
    expect(r2.body.error).toBe("POINT_DEDUCT_UNCONFIGURED");

    const r3 = await request(appUnconfigured)
      .post("/v1/mosquito-attack/shop/purchase-weapon")
      .set("Authorization", "Bearer tok")
      .send({
        weaponKey: "basic",
        requestId: "550e8400-e29b-41d4-a716-446655440004",
      });
    expect(r3.status).toBe(400);
    expect(r3.body.error).toBe("VALIDATION_ERROR");
  });

  it("verifies AdMob SSV ECDSA signature, forwards reward, deduplicates tx, and accepts Verify URL ping", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const keyId = 3335741209;
    const forwardedUrls: string[] = [];

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("verifier-keys.json")) {
        return new Response(
          JSON.stringify({ keys: [{ keyId, pem: publicPem }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (s.startsWith("https://auth.togu.co.id/api/ads-reward")) {
        forwardedUrls.push(s);
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const saveService = makeFakeSaveStore(["basic"]);
    const app = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({ saveService, pointDeductKey: "k" }),
      admobSsvService: new AdmobSsvService({
        adsAppKey: "my-app-key-xyz",
        adsPrivateKey: "879da9",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    });

    // 1. Valid signed callback forwards to auth.togu.co.id/api/ads-reward
    const validQuery = signSsvQuery(
      "ad_network=5450213213286189855&ad_unit=123456&custom_data=platform_coins&reward_amount=10&reward_item=hundredapps_coins&timestamp=1700000000000&transaction_id=tx-abc-001&user_id=243",
      privateKey,
      keyId
    );
    const rValid = await request(app).get(`/v1/mosquito-attack/admob/ssv?${validQuery}`);
    expect(rValid.status).toBe(200);
    expect(rValid.body).toEqual({ ok: true, credited: true, rewards: 10 });
    expect(forwardedUrls).toHaveLength(1);
    const fwd = new URL(forwardedUrls[0]);
    expect(fwd.searchParams.get("appUserId")).toBe("243");
    expect(fwd.searchParams.get("rewards")).toBe("10");
    expect(fwd.searchParams.get("eventId")).toBe("tx-abc-001");
    expect(fwd.searchParams.get("appKey")).toBe("my-app-key-xyz");
    expect(fwd.searchParams.get("timestamp")).toBe("1700000000000");
    const expectedMd5 = crypto
      .createHash("md5")
      .update("1700000000000tx-abc-00124310879da9")
      .digest("hex");
    expect(fwd.searchParams.get("signature")).toBe(expectedMd5);

    // 2. Duplicate transaction_id is deduplicated without forwarding again
    const rDup = await request(app).get(`/v1/mosquito-attack/admob/ssv?${validQuery}`);
    expect(rDup.status).toBe(200);
    expect(rDup.body).toEqual({ ok: true, duplicate: true });
    expect(forwardedUrls).toHaveLength(1);

    // 3. AdMob Console Verify URL ping (non-numeric/missing user_id) returns 200 without forwarding
    const pingQuery = signSsvQuery(
      "ad_network=5450213213286189855&ad_unit=123456&reward_amount=10&reward_item=Reward&timestamp=1700000000001&transaction_id=ping-1",
      privateKey,
      keyId
    );
    const rPing = await request(app).get(`/v1/mosquito-attack/admob/ssv?${pingQuery}`);
    expect(rPing.status).toBe(200);
    expect(rPing.body).toEqual({ ok: true, verified: true, testPing: true });
    expect(forwardedUrls).toHaveLength(1);

    // 4. Tampered parameter fails signature verification with 400
    const tamperedQuery = validQuery.replace("reward_amount=10", "reward_amount=999999");
    const rBad = await request(app).get(`/v1/mosquito-attack/admob/ssv?${tamperedQuery}`);
    expect(rBad.status).toBe(400);
    expect(rBad.body.error).toBe("INVALID_SIGNATURE");
    expect(forwardedUrls).toHaveLength(1);
  });

  it("purchases a local game coin pack successfully using server-side deduct key", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://auth.togu.co.id/api/point-deduct");
      const headers = init?.headers as Record<string, string>;
      expect(headers["X-Point-Deduct-Key"]).toBe("secret-deduct-key");
      expect(headers["Authorization"]).toBe("Bearer my-access-token");
      const body = JSON.parse(String(init?.body));
      expect(body.amount).toBe(25);
      expect(body.description).toContain("150 Game Coins");
      return new Response(
        JSON.stringify({ success: true, data: { point: 475 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const saveService = makeFakeSaveStore(["basic"]);
    const app = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "secret-deduct-key",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
      admobSsvService: new AdmobSsvService(),
    });

    const res = await request(app)
      .post("/v1/mosquito-attack/shop/purchase-coins")
      .set("Authorization", "Bearer my-access-token")
      .send({
        packKey: "coins_medium",
        requestId: "550e8400-e29b-41d4-a716-446655440010",
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      packKey: "coins_medium",
      gameCoins: 150,
      chargedAmount: 25,
      remainingPoints: 475,
    });
  });

  it("handles insufficient points, validation errors, and unconfigured key for coin packs", async () => {
    const fetchInsufficient = vi.fn(async () =>
      new Response(
        JSON.stringify({ success: false, message: "Insufficient points" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      )
    );
    const saveService = makeFakeSaveStore(["basic"]);
    const appInsufficient = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "secret-deduct-key",
        fetchImpl: fetchInsufficient as unknown as typeof fetch,
      }),
      admobSsvService: new AdmobSsvService(),
    });

    const r1 = await request(appInsufficient)
      .post("/v1/mosquito-attack/shop/purchase-coins")
      .set("Authorization", "Bearer tok")
      .send({
        packKey: "coins_large",
        requestId: "550e8400-e29b-41d4-a716-446655440011",
      });
    expect(r1.status).toBe(400);
    expect(r1.body.error).toBe("INSUFFICIENT_PLATFORM_COINS");

    const rBadPack = await request(appInsufficient)
      .post("/v1/mosquito-attack/shop/purchase-coins")
      .set("Authorization", "Bearer tok")
      .send({
        packKey: "coins_mega",
        requestId: "550e8400-e29b-41d4-a716-446655440012",
      });
    expect(rBadPack.status).toBe(400);
    expect(rBadPack.body.error).toBe("VALIDATION_ERROR");

    const appUnconfigured = createApp({
      saveService,
      verifyToken: makeTestAuthMiddleware(),
      rateLimiter: (_req, _res, next) => next(),
      checkHealth: async () => true,
      platformShopService: new PlatformShopService({
        saveService,
        pointDeductKey: "",
      }),
      admobSsvService: new AdmobSsvService(),
    });

    const rUnconf = await request(appUnconfigured)
      .post("/v1/mosquito-attack/shop/purchase-coins")
      .set("Authorization", "Bearer tok")
      .send({
        packKey: "coins_small",
        requestId: "550e8400-e29b-41d4-a716-446655440013",
      });
    expect(rUnconf.status).toBe(503);
    expect(rUnconf.body.error).toBe("POINT_DEDUCT_UNCONFIGURED");
  });
});
