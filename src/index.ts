import { loadEnv } from "./config/env";
import { checkDatabaseHealth, createPrismaClient } from "./db/prisma";
import { createVerifyToguToken } from "./middleware/verifyToguToken";
import { createSaveRateLimiter } from "./middleware/rateLimiter";
import { PrismaSaveService } from "./services/saveService";
import { PlatformShopService } from "./services/platformShopService";
import { AdmobSsvService } from "./services/admobSsvService";
import { createApp } from "./app";

function main(): void {
  const env = loadEnv();
  const prisma = createPrismaClient();
  const saveService = new PrismaSaveService(prisma);
  const verifyToken = createVerifyToguToken({
    userInfoUrl: env.TOGU_OIDC_USERINFO_URL,
    cacheTtlMs: env.OIDC_CACHE_TTL_MS,
    timeoutMs: env.OIDC_TIMEOUT_MS,
  });
  const rateLimiter = createSaveRateLimiter(env.RATE_LIMIT_PER_MIN);
  const platformShopService = new PlatformShopService({
    saveService,
    pointDeductUrl: env.TOGU_POINT_DEDUCT_URL,
    pointBalanceUrl: env.TOGU_POINT_BALANCE_URL,
    pointDeductKey: env.TOGU_POINT_DEDUCT_KEY,
  });
  const admobSsvService = new AdmobSsvService({
    verifierKeysUrl: env.ADMOB_VERIFIER_KEYS_URL,
    adsRewardUrl: env.TOGU_ADS_REWARD_URL,
    adsAppKey: env.HUNDREDAPPS_ADS_APP_KEY,
    adsPrivateKey: env.HUNDREDAPPS_ADS_PRIVATE_KEY,
    defaultRewardAmount: env.PLATFORM_AD_REWARD_DEFAULT,
  });

  const app = createApp({
    saveService,
    verifyToken,
    rateLimiter,
    checkHealth: () => checkDatabaseHealth(prisma),
    platformShopService,
    admobSsvService,
    corsOrigin: env.CORS_ORIGIN,
    trustProxy: env.TRUST_PROXY,
  });

  const server = app.listen(env.PORT, () => {
    console.log(
      `Mosquito Attack Cloud Save API listening on port ${env.PORT} (${env.NODE_ENV})`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
