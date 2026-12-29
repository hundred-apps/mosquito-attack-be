import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createVerifyToguToken } from "../src/middleware/verifyToguToken";

function buildTestApp(options: Parameters<typeof createVerifyToguToken>[0]) {
  const app = express();
  app.get("/me", createVerifyToguToken(options), (req, res) => {
    res.json({ sub: req.oidcSub });
  });
  return app;
}

describe("verifyToguToken", () => {
  it("rejects missing or malformed Authorization header with 401 TOKEN_INVALID", async () => {
    const fetchMock = vi.fn();
    const app = buildTestApp({ fetchImpl: fetchMock as unknown as typeof fetch });

    const r1 = await request(app).get("/me");
    expect(r1.status).toBe(401);
    expect(r1.body.error).toBe("TOKEN_INVALID");

    const r2 = await request(app).get("/me").set("Authorization", "Basic abc");
    expect(r2.status).toBe(401);
    expect(r2.body.error).toBe("TOKEN_INVALID");

    const r3 = await request(app).get("/me").set("Authorization", "Bearer   ");
    expect(r3.status).toBe(401);
    expect(r3.body.error).toBe("TOKEN_INVALID");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("verifies token via /oidc/me and caches sub until TTL expires", async () => {
    let now = 1_000;
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ sub: "user-123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    const app = buildTestApp({
      userInfoUrl: "https://auth.togu.co.id/oidc/me",
      cacheTtlMs: 5_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowImpl: () => now,
    });

    const first = await request(app)
      .get("/me")
      .set("Authorization", "Bearer opaque-token-1");
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ sub: "user-123" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within TTL -> served from cache
    now = 4_000;
    const second = await request(app)
      .get("/me")
      .set("Authorization", "Bearer opaque-token-1");
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ sub: "user-123" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past TTL -> re-fetched
    now = 6_500;
    const third = await request(app)
      .get("/me")
      .set("Authorization", "Bearer opaque-token-1");
    expect(third.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns 401 when OIDC returns 401 or 403", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 401 }));
    const app = buildTestApp({ fetchImpl: fetchMock as unknown as typeof fetch });

    const res = await request(app)
      .get("/me")
      .set("Authorization", "Bearer expired-token");
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("TOKEN_INVALID");
  });

  it("returns 503 AUTH_UNAVAILABLE on OIDC 5xx or network failure", async () => {
    const app500 = buildTestApp({
      fetchImpl: vi.fn(async () => new Response("", { status: 502 })) as unknown as typeof fetch,
    });
    const r1 = await request(app500)
      .get("/me")
      .set("Authorization", "Bearer some-token");
    expect(r1.status).toBe(503);
    expect(r1.body.error).toBe("AUTH_UNAVAILABLE");

    const appNet = buildTestApp({
      fetchImpl: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const r2 = await request(appNet)
      .get("/me")
      .set("Authorization", "Bearer some-token");
    expect(r2.status).toBe(503);
    expect(r2.body.error).toBe("AUTH_UNAVAILABLE");
  });

  it("returns 401 when OIDC returns missing or overly long sub", async () => {
    const appEmpty = buildTestApp({
      fetchImpl: vi.fn(async () =>
        new Response(JSON.stringify({ sub: "" }), { status: 200 })
      ) as unknown as typeof fetch,
    });
    const r1 = await request(appEmpty)
      .get("/me")
      .set("Authorization", "Bearer bad-sub");
    expect(r1.status).toBe(401);
    expect(r1.body.error).toBe("TOKEN_INVALID");

    const appLong = buildTestApp({
      fetchImpl: vi.fn(async () =>
        new Response(JSON.stringify({ sub: "x".repeat(192) }), { status: 200 })
      ) as unknown as typeof fetch,
    });
    const r2 = await request(appLong)
      .get("/me")
      .set("Authorization", "Bearer long-sub");
    expect(r2.status).toBe(401);
    expect(r2.body.error).toBe("TOKEN_INVALID");
  });
});
