import {
  Router,
  type Request,
  type Response,
  type NextFunction,
  type RequestHandler,
} from "express";
import { putSaveRequestSchema } from "../schemas/saveSchema";
import type { SaveStore } from "../services/saveService";

export interface SaveRouterDeps {
  saveService: SaveStore;
  verifyToken: RequestHandler;
  rateLimiter: RequestHandler;
  checkHealth: () => Promise<boolean>;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createSaveRouter(deps: SaveRouterDeps): Router {
  const router = Router();

  router.get(
    "/health",
    asyncHandler(async (_req, res) => {
      const healthy = await deps.checkHealth();
      if (!healthy) {
        res.status(503).json({
          status: "error",
          error: "DB_UNAVAILABLE",
          message: "Database health check failed.",
        });
        return;
      }
      res.status(200).json({ status: "ok" });
    })
  );

  router.get(
    "/save",
    deps.verifyToken,
    deps.rateLimiter,
    asyncHandler(async (req, res) => {
      const oidcSub = req.oidcSub!;
      const save = await deps.saveService.getPlayerSave(oidcSub);
      if (!save) {
        res.status(404).json({
          error: "SAVE_NOT_FOUND",
          message: "No cloud save exists yet for this account.",
        });
        return;
      }
      res.setHeader("ETag", `"rev-${save.revision}"`);
      res.status(200).json(save);
    })
  );

  router.put(
    "/save",
    deps.verifyToken,
    deps.rateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = putSaveRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Invalid save payload.",
          details: parsed.error.issues,
        });
        return;
      }

      const oidcSub = req.oidcSub!;
      const result = await deps.saveService.putPlayerSave(oidcSub, parsed.data);

      if (result.status === "conflict") {
        res.status(409).json({
          error: "REVISION_CONFLICT",
          message: "Cloud save has been updated by another device.",
          serverSave: result.serverSave,
        });
        return;
      }

      res.setHeader("ETag", `"rev-${result.save.revision}"`);
      const statusCode = result.status === "created" ? 201 : 200;
      res.status(statusCode).json(result.save);
    })
  );

  router.delete(
    "/save",
    deps.verifyToken,
    deps.rateLimiter,
    asyncHandler(async (req, res) => {
      const oidcSub = req.oidcSub!;
      await deps.saveService.deletePlayerSave(oidcSub);
      res.status(204).send();
    })
  );

  return router;
}
