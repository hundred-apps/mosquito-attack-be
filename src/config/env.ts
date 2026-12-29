import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  TOGU_OIDC_USERINFO_URL: z
    .string()
    .url()
    .default("https://auth.togu.co.id/oidc/me"),
  OIDC_CACHE_TTL_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),
  OIDC_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(10_000).default(30),
  CORS_ORIGIN: z.string().default("*"),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
