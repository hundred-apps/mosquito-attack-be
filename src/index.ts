import { loadEnv } from "./config/env";
import { checkDatabaseHealth, createPrismaClient } from "./db/prisma";
import { createVerifyToguToken } from "./middleware/verifyToguToken";
import { createSaveRateLimiter } from "./middleware/rateLimiter";
import { PrismaSaveService } from "./services/saveService";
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

  const app = createApp({
    saveService,
    verifyToken,
    rateLimiter,
    checkHealth: () => checkDatabaseHealth(prisma),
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
