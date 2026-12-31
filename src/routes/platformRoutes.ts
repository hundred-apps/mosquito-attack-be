import {
  Router,
  type Request,
  type Response,
  type NextFunction,
  type RequestHandler,
} from "express";
import { z } from "zod";
import type { PlatformShopService } from "../services/platformShopService";
import type { AdmobSsvService } from "../services/admobSsvService";

const purchaseWeaponSchema = z.object({
  weaponKey: z.enum(["rapid", "power", "wide"]),
  requestId: z.string().uuid("requestId must be a valid UUID"),
});

const purchaseCoinsSchema = z.object({
  packKey: z.enum(["coins_small", "coins_medium", "coins_large"]),
  requestId: z.string().uuid("requestId must be a valid UUID"),
});

export interface PlatformRouterDeps {
  platformShopService: PlatformShopService;
  admobSsvService: AdmobSsvService;
  verifyToken: RequestHandler;
  rateLimiter: RequestHandler;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createPlatformRouter(deps: PlatformRouterDeps): Router {
  const router = Router();

  router.post(
    "/shop/purchase-weapon",
    deps.verifyToken,
    deps.rateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = purchaseWeaponSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: "VALIDATION_ERROR",
          message: "Invalid weapon purchase request.",
          details: parsed.error.issues,
        });
        return;
      }

      const accessToken = req.accessToken;
      const oidcSub = req.oidcSub;
      if (!accessToken || !oidcSub) {
        res.status(401).json({
          success: false,
          error: "TOKEN_INVALID",
          message: "Missing authenticated session.",
        });
        return;
      }

      const result = await deps.platformShopService.purchaseWeapon({
        oidcSub,
        accessToken,
        weaponKey: parsed.data.weaponKey,
        requestId: parsed.data.requestId,
      });

      switch (result.status) {
        case "ok":
          res.status(200).json({
            success: true,
            weaponKey: result.weaponKey,
            chargedAmount: result.chargedAmount,
            remainingPoints: result.remainingPoints,
          });
          return;
        case "already_owned":
          res.status(409).json({
            success: false,
            error: "ALREADY_OWNED",
            message: "You already own this weapon.",
          });
          return;
        case "insufficient_points":
          res.status(400).json({
            success: false,
            error: "INSUFFICIENT_PLATFORM_COINS",
            message: result.message,
          });
          return;
        case "token_invalid":
          res.status(401).json({
            success: false,
            error: "TOKEN_INVALID",
            message: "Session expired. Please sign in again.",
          });
          return;
        case "unconfigured":
          res.status(503).json({
            success: false,
            error: "POINT_DEDUCT_UNCONFIGURED",
            message: "Platform coin purchases are not configured on the server yet.",
          });
          return;
        case "failed":
          res.status(502).json({
            success: false,
            error: "DEDUCT_FAILED",
            message: result.message,
          });
          return;
      }
    })
  );

  router.post(
    "/shop/purchase-coins",
    deps.verifyToken,
    deps.rateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = purchaseCoinsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: "VALIDATION_ERROR",
          message: "Invalid coin pack purchase request.",
          details: parsed.error.issues,
        });
        return;
      }

      const accessToken = req.accessToken;
      const oidcSub = req.oidcSub;
      if (!accessToken || !oidcSub) {
        res.status(401).json({
          success: false,
          error: "TOKEN_INVALID",
          message: "Missing authenticated session.",
        });
        return;
      }

      const result = await deps.platformShopService.purchaseCoinPack({
        oidcSub,
        accessToken,
        packKey: parsed.data.packKey,
        requestId: parsed.data.requestId,
      });

      switch (result.status) {
        case "ok":
          res.status(200).json({
            success: true,
            packKey: result.packKey,
            gameCoins: result.gameCoins,
            chargedAmount: result.chargedAmount,
            remainingPoints: result.remainingPoints,
          });
          return;
        case "insufficient_points":
          res.status(400).json({
            success: false,
            error: "INSUFFICIENT_PLATFORM_COINS",
            message: result.message,
          });
          return;
        case "token_invalid":
          res.status(401).json({
            success: false,
            error: "TOKEN_INVALID",
            message: "Session expired. Please sign in again.",
          });
          return;
        case "unconfigured":
          res.status(503).json({
            success: false,
            error: "POINT_DEDUCT_UNCONFIGURED",
            message: "Platform coin purchases are not configured on the server yet.",
          });
          return;
        case "failed":
          res.status(502).json({
            success: false,
            error: "DEDUCT_FAILED",
            message: result.message,
          });
          return;
      }
    })
  );

  // Public Google AdMob Server-Side Verification (SSV) callback bridge.
  router.get(
    "/admob/ssv",
    asyncHandler(async (req, res) => {
      const outcome = await deps.admobSsvService.handleCallback(req.originalUrl);
      res.status(outcome.httpStatus).json(outcome.body);
    })
  );

  return router;
}
