import rateLimit from "express-rate-limit";
import type { RequestHandler } from "express";

export function createSaveRateLimiter(maxPerMinute: number = 30): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: maxPerMinute,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req) => req.oidcSub ?? req.ip ?? "anonymous",
    handler: (_req, res) => {
      res.status(429).json({
        error: "RATE_LIMITED",
        message: "Too many requests. Please try again later.",
      });
    },
  });
}
