import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { createVerifyToguToken } from "../src/middleware/verifyToguToken";
import { createSaveRateLimiter } from "../src/middleware/rateLimiter";
import {
  STAGE_COUNT,
  normalizeSaveData,
  type PutSaveRequest,
  type SaveData,
} from "../src/schemas/saveSchema";
import type {
  PutSaveResult,
  SaveEnvelope,
  SaveStore,
} from "../src/services/saveService";

class InMemorySaveStore implements SaveStore {
  private readonly rows = new Map<string, SaveEnvelope>();

  async getPlayerSave(oidcSub: string): Promise<SaveEnvelope | null> {
    const existing = this.rows.get(oidcSub);
    return existing ? structuredClone(existing) : null;
  }

  async putPlayerSave(
    oidcSub: string,
    input: PutSaveRequest
  ): Promise<PutSaveResult> {
    const normalized = normalizeSaveData(input.data);
    const existing = this.rows.get(oidcSub);

    if (input.baseRevision === 0) {
      if (existing) {
        return { status: "conflict", serverSave: structuredClone(existing) };
      }
      const created: SaveEnvelope = {
        schemaVersion: input.schemaVersion,
        revision: 1,
        updatedAt: new Date().toISOString(),
        data: normalized,
      };
      this.rows.set(oidcSub, created);
      return { status: "created", save: structuredClone(created) };
    }

    if (!existing || existing.revision !== input.baseRevision) {
      return {
        status: "conflict",
        serverSave: existing ? structuredClone(existing) : null,
      };
    }

    const merged: SaveData = {
      ...normalized,
      monetization: {
        ...normalized.monetization,
        removeAdsOwned:
          existing.data.monetization.removeAdsOwned ||
          normalized.monetization.removeAdsOwned,
      },
    };
    const updated: SaveEnvelope = {
      schemaVersion: input.schemaVersion,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
      data: merged,
    };
    this.rows.set(oidcSub, updated);
    return { status: "updated", save: structuredClone(updated) };
  }

  async deletePlayerSave(oidcSub: string): Promise<void> {
    this.rows.delete(oidcSub);
  }
}

function makeSampleData(overrides: Partial<SaveData> = {}): SaveData {
  return {
    adventure: {
      stars: [3, 2, 1, ...Array(STAGE_COUNT - 3).fill(0)],
      bestScore: 1480,
    },
    swarm: { bestScore: 4155 },
    arsenal: {
      coins: 420,
      ownedWeapons: ["basic", "rapid"],
      equippedWeapon: "rapid",
      upgradeRanks: { basic: 1, rapid: 2, power: 1, wide: 1 },
    },
    missions: { kills: 50, shots: 5, claimed: ["kills_50", "sprays_5"] },
    daily: { day: 20816, kills: 14, wins: 1, sprays: 30, claimed: ["sprays"] },
    monetization: {
      removeAdsOwned: false,
      freeCoinsDay: 20816,
      freeCoinsCount: 2,
    },
    ...overrides,
  };
}

function buildTestApp(options?: { healthy?: boolean; rateLimit?: number }) {
  const tokenToSub: Record<string, string> = {
    "token-user-a": "oidc-sub-a",
    "token-user-b": "oidc-sub-b",
  };
  const fetchMock: typeof fetch = async (_url, init) => {
    const authHeader = (init?.headers as Record<string, string>)?.Authorization;
    const token = authHeader?.replace("Bearer ", "");
    const sub = token ? tokenToSub[token] : undefined;
    if (!sub) return new Response("", { status: 401 });
    return new Response(JSON.stringify({ sub }), { status: 200 });
  };

  return createApp({
    saveService: new InMemorySaveStore(),
    verifyToken: createVerifyToguToken({ fetchImpl: fetchMock, cacheTtlMs: 60_000 }),
    rateLimiter: createSaveRateLimiter(options?.rateLimit ?? 100),
    checkHealth: async () => options?.healthy ?? true,
  });
}

describe("Cloud Save API (/v1/mosquito-attack)", () => {
  it("supports health check (200 ok and 503 unhealthy)", async () => {
    const okRes = await request(buildTestApp({ healthy: true })).get(
      "/v1/mosquito-attack/health"
    );
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({ status: "ok" });

    const badRes = await request(buildTestApp({ healthy: false })).get(
      "/v1/mosquito-attack/health"
    );
    expect(badRes.status).toBe(503);
    expect(badRes.body.error).toBe("DB_UNAVAILABLE");
  });

  it("completes the full CRUD, conflict, validation, delete, and entitlement flow", async () => {
    const app = buildTestApp();
    const authA = { Authorization: "Bearer token-user-a" };
    const authB = { Authorization: "Bearer token-user-b" };

    // 2. Missing token -> 401
    const noAuth = await request(app).get("/v1/mosquito-attack/save");
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error).toBe("TOKEN_INVALID");

    // 3. New user -> 404 SAVE_NOT_FOUND
    const initial = await request(app)
      .get("/v1/mosquito-attack/save")
      .set(authA);
    expect(initial.status).toBe(404);
    expect(initial.body.error).toBe("SAVE_NOT_FOUND");

    // 4. First save (baseRevision: 0) -> 201 Created, revision 1, ETag
    const createRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "android", appVersion: "1.53.0" },
        data: makeSampleData(),
      });
    expect(createRes.status).toBe(201);
    expect(createRes.headers.etag).toBe('"rev-1"');
    expect(createRes.body.revision).toBe(1);
    expect(createRes.body.data.arsenal.coins).toBe(420);

    // 5. GET returns exact saved data and ETag
    const getRes = await request(app)
      .get("/v1/mosquito-attack/save")
      .set(authA);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.etag).toBe('"rev-1"');
    expect(getRes.body.revision).toBe(1);
    expect(getRes.body.data).toEqual(createRes.body.data);

    // Multi-user isolation: User B does not see User A's save
    const userBGet = await request(app)
      .get("/v1/mosquito-attack/save")
      .set(authB);
    expect(userBGet.status).toBe(404);

    // 6. Normal update (baseRevision: 1) -> 200 OK, revision 2, removeAdsOwned = true
    const updateRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 1,
        device: { platform: "ios", appVersion: "1.53.0" },
        data: makeSampleData({
          arsenal: { ...makeSampleData().arsenal, coins: 700 },
          monetization: {
            removeAdsOwned: true,
            freeCoinsDay: 20816,
            freeCoinsCount: 3,
          },
        }),
      });
    expect(updateRes.status).toBe(200);
    expect(updateRes.headers.etag).toBe('"rev-2"');
    expect(updateRes.body.revision).toBe(2);
    expect(updateRes.body.data.monetization.removeAdsOwned).toBe(true);

    // 7. Stale update (baseRevision: 1) -> 409 REVISION_CONFLICT with serverSave
    const staleRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 1,
        device: { platform: "android", appVersion: "1.53.0" },
        data: makeSampleData(),
      });
    expect(staleRes.status).toBe(409);
    expect(staleRes.body.error).toBe("REVISION_CONFLICT");
    expect(staleRes.body.serverSave.revision).toBe(2);

    // 8. Duplicate create (baseRevision: 0) -> 409 REVISION_CONFLICT
    const dupCreateRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "android", appVersion: "1.53.0" },
        data: makeSampleData(),
      });
    expect(dupCreateRes.status).toBe(409);
    expect(dupCreateRes.body.error).toBe("REVISION_CONFLICT");
    expect(dupCreateRes.body.serverSave.revision).toBe(2);

    // 11. removeAdsOwned cannot be downgraded from true to false
    const downgradeRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 2,
        device: { platform: "android", appVersion: "1.53.0" },
        data: makeSampleData({
          monetization: {
            removeAdsOwned: false,
            freeCoinsDay: 20816,
            freeCoinsCount: 4,
          },
        }),
      });
    expect(downgradeRes.status).toBe(200);
    expect(downgradeRes.body.revision).toBe(3);
    expect(downgradeRes.body.data.monetization.removeAdsOwned).toBe(true);
    expect(downgradeRes.body.data.monetization.freeCoinsCount).toBe(4);

    // 9. Validation errors (bad stars, negative coins, malformed JSON) -> 400
    const badStarsRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 3,
        device: { platform: "android", appVersion: "1.53.0" },
        data: {
          ...makeSampleData(),
          adventure: { stars: [3, 2], bestScore: 10 },
        },
      });
    expect(badStarsRes.status).toBe(400);
    expect(badStarsRes.body.error).toBe("VALIDATION_ERROR");

    const negCoinsRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .send({
        schemaVersion: 1,
        baseRevision: 3,
        device: { platform: "android", appVersion: "1.53.0" },
        data: {
          ...makeSampleData(),
          arsenal: { ...makeSampleData().arsenal, coins: -5 },
        },
      });
    expect(negCoinsRes.status).toBe(400);
    expect(negCoinsRes.body.error).toBe("VALIDATION_ERROR");

    const malformedJsonRes = await request(app)
      .put("/v1/mosquito-attack/save")
      .set(authA)
      .set("Content-Type", "application/json")
      .send("{invalid json");
    expect(malformedJsonRes.status).toBe(400);
    expect(malformedJsonRes.body.error).toBe("VALIDATION_ERROR");

    // 10. Idempotent DELETE twice -> both 204, then GET -> 404
    const del1 = await request(app)
      .delete("/v1/mosquito-attack/save")
      .set(authA);
    expect(del1.status).toBe(204);

    const del2 = await request(app)
      .delete("/v1/mosquito-attack/save")
      .set(authA);
    expect(del2.status).toBe(204);

    const afterDelete = await request(app)
      .get("/v1/mosquito-attack/save")
      .set(authA);
    expect(afterDelete.status).toBe(404);
  });

  it("enforces per-user rate limit with 429 RATE_LIMITED", async () => {
    const app = buildTestApp({ rateLimit: 2 });
    const authA = { Authorization: "Bearer token-user-a" };

    expect((await request(app).get("/v1/mosquito-attack/save").set(authA)).status).toBe(404);
    expect((await request(app).get("/v1/mosquito-attack/save").set(authA)).status).toBe(404);

    const limited = await request(app).get("/v1/mosquito-attack/save").set(authA);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("RATE_LIMITED");
  });
});
