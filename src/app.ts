import express, { type Express, type RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import { createSaveRouter } from "./routes/saveRoutes";
import { createPlatformRouter } from "./routes/platformRoutes";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import type { SaveStore } from "./services/saveService";
import type { PlatformShopService } from "./services/platformShopService";
import type { AdmobSsvService } from "./services/admobSsvService";

export interface AppDependencies {
  saveService: SaveStore;
  verifyToken: RequestHandler;
  rateLimiter: RequestHandler;
  checkHealth: () => Promise<boolean>;
  platformShopService?: PlatformShopService;
  admobSsvService?: AdmobSsvService;
  corsOrigin?: string;
  trustProxy?: number;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.set("trust proxy", deps.trustProxy ?? 1);
  app.use(helmet());

  const originSetting = deps.corsOrigin?.trim() ?? "*";
  const corsOrigin =
    originSetting === "*"
      ? true
      : originSetting.split(",").map((s) => s.trim()).filter(Boolean);
  app.use(cors({ origin: corsOrigin }));

  app.use(express.json({ limit: "32kb" }));

  app.use(
    "/v1/mosquito-attack",
    createSaveRouter({
      saveService: deps.saveService,
      verifyToken: deps.verifyToken,
      rateLimiter: deps.rateLimiter,
      checkHealth: deps.checkHealth,
    })
  );

  if (deps.platformShopService && deps.admobSsvService) {
    app.use(
      "/v1/mosquito-attack",
      createPlatformRouter({
        platformShopService: deps.platformShopService,
        admobSsvService: deps.admobSsvService,
        verifyToken: deps.verifyToken,
        rateLimiter: deps.rateLimiter,
      })
    );
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
