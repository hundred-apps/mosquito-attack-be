import crypto from "node:crypto";
import type { Request, Response, NextFunction, RequestHandler } from "express";

declare global {
  namespace Express {
    interface Request {
      oidcSub?: string;
      accessToken?: string;
    }
  }
}

export interface VerifyToguTokenOptions {
  userInfoUrl?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  maxCacheEntries?: number;
  fetchImpl?: typeof fetch;
  nowImpl?: () => number;
}

interface CachedIdentity {
  sub: string;
  expiresAt: number;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function createVerifyToguToken(
  options: VerifyToguTokenOptions = {}
): RequestHandler {
  const userInfoUrl =
    options.userInfoUrl ??
    process.env.TOGU_OIDC_USERINFO_URL ??
    "https://auth.togu.co.id/oidc/me";
  const cacheTtlMs = options.cacheTtlMs ?? 60_000;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxCacheEntries = options.maxCacheEntries ?? 5_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowImpl = options.nowImpl ?? Date.now;

  const tokenCache = new Map<string, CachedIdentity>();

  function getCached(key: string): string | null {
    if (cacheTtlMs <= 0) return null;
    const entry = tokenCache.get(key);
    if (!entry) return null;
    if (nowImpl() >= entry.expiresAt) {
      tokenCache.delete(key);
      return null;
    }
    // Refresh insertion order for simple LRU eviction.
    tokenCache.delete(key);
    tokenCache.set(key, entry);
    return entry.sub;
  }

  function setCached(key: string, sub: string): void {
    if (cacheTtlMs <= 0) return;
    if (tokenCache.has(key)) {
      tokenCache.delete(key);
    } else if (tokenCache.size >= maxCacheEntries) {
      const oldest = tokenCache.keys().next().value;
      if (oldest !== undefined) tokenCache.delete(oldest);
    }
    tokenCache.set(key, { sub, expiresAt: nowImpl() + cacheTtlMs });
  }

  return async function verifyToguToken(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      res.status(401).json({
        error: "TOKEN_INVALID",
        message: "Missing Bearer authorization token.",
      });
      return;
    }

    const accessToken = header.slice("Bearer ".length).trim();
    if (!accessToken) {
      res.status(401).json({
        error: "TOKEN_INVALID",
        message: "Empty Bearer authorization token.",
      });
      return;
    }

    const key = hashToken(accessToken);
    const cachedSub = getCached(key);
    if (cachedSub) {
      req.oidcSub = cachedSub;
      req.accessToken = accessToken;
      next();
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(userInfoUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        res.status(401).json({
          error: "TOKEN_INVALID",
          message: "Access token is invalid or expired.",
        });
        return;
      }

      if (!response.ok) {
        res.status(503).json({
          error: "AUTH_UNAVAILABLE",
          message: "Unable to verify session with identity provider.",
        });
        return;
      }

      const profile = (await response.json()) as { sub?: unknown };
      const sub = typeof profile.sub === "string" ? profile.sub.trim() : "";
      if (!sub || sub.length > 191) {
        res.status(401).json({
          error: "TOKEN_INVALID",
          message: "Identity provider returned an invalid subject.",
        });
        return;
      }

      setCached(key, sub);
      req.oidcSub = sub;
      req.accessToken = accessToken;
      next();
    } catch {
      res.status(503).json({
        error: "AUTH_UNAVAILABLE",
        message: "Identity provider verification timed out or failed.",
      });
    } finally {
      clearTimeout(timeout);
    }
  };
}
