import crypto from "node:crypto";

export interface AdmobVerifierKey {
  keyId: number;
  pem: string;
}

export interface AdmobSsvServiceOptions {
  verifierKeysUrl?: string;
  adsRewardUrl?: string;
  adsAppKey?: string;
  adsPrivateKey?: string;
  defaultRewardAmount?: number;
  keysCacheTtlMs?: number;
  maxProcessedTransactions?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  nowImpl?: () => number;
}

export type AdmobSsvResult =
  | { httpStatus: 200; body: Record<string, unknown> }
  | { httpStatus: 400 | 502 | 503; body: Record<string, unknown> };

function base64UrlToBuffer(value: string): Buffer {
  let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  while (normalized.length % 4 !== 0) {
    normalized += "=";
  }
  return Buffer.from(normalized, "base64");
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export class AdmobSsvService {
  private readonly verifierKeysUrl: string;
  private readonly adsRewardUrl: string;
  private readonly adsAppKey: string;
  private readonly adsPrivateKey: string;
  private readonly defaultRewardAmount: number;
  private readonly keysCacheTtlMs: number;
  private readonly maxProcessedTransactions: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowImpl: () => number;

  private cachedKeys = new Map<number, string>();
  private keysFetchedAtMs = 0;
  private processedTxIds = new Set<string>();

  constructor(options: AdmobSsvServiceOptions = {}) {
    this.verifierKeysUrl =
      options.verifierKeysUrl ??
      "https://www.gstatic.com/admob/reward/verifier-keys.json";
    this.adsRewardUrl =
      options.adsRewardUrl ?? "https://auth.togu.co.id/api/ads-reward";
    this.adsAppKey = (options.adsAppKey ?? "").trim();
    this.adsPrivateKey = (options.adsPrivateKey ?? "").trim();
    this.defaultRewardAmount = options.defaultRewardAmount ?? 10;
    this.keysCacheTtlMs = options.keysCacheTtlMs ?? 12 * 60 * 60 * 1000;
    this.maxProcessedTransactions = options.maxProcessedTransactions ?? 10_000;
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowImpl = options.nowImpl ?? Date.now;
  }

  async handleCallback(originalUrl: string): Promise<AdmobSsvResult> {
    const qIndex = originalUrl.indexOf("?");
    if (qIndex === -1) {
      return {
        httpStatus: 400,
        body: { ok: false, error: "MISSING_QUERY_STRING" },
      };
    }

    const rawQuery = originalUrl.slice(qIndex + 1);
    const sigMarker = "&signature=";
    const sigIndex = rawQuery.indexOf(sigMarker);
    if (sigIndex === -1) {
      return {
        httpStatus: 400,
        body: { ok: false, error: "MISSING_SIGNATURE" },
      };
    }

    const params = new URLSearchParams(rawQuery);
    const signatureRaw = params.get("signature")?.trim() ?? "";
    const keyIdRaw = params.get("key_id")?.trim() ?? "";
    const keyId = Number.parseInt(keyIdRaw, 10);

    if (!signatureRaw || !Number.isInteger(keyId)) {
      return {
        httpStatus: 400,
        body: { ok: false, error: "INVALID_SIGNATURE_PARAMS" },
      };
    }

    const pem = await this.getVerifierPem(keyId);
    if (!pem) {
      return {
        httpStatus: 400,
        body: { ok: false, error: "UNKNOWN_KEY_ID" },
      };
    }

    const rawSignedSegment = rawQuery.slice(0, sigIndex);
    const decodedSignedSegment = safeDecodeURIComponent(rawSignedSegment);
    const sigBuffer = base64UrlToBuffer(signatureRaw);

    const isValid =
      this.verifyEcdsa(pem, decodedSignedSegment, sigBuffer) ||
      (decodedSignedSegment !== rawSignedSegment &&
        this.verifyEcdsa(pem, rawSignedSegment, sigBuffer));

    if (!isValid) {
      return {
        httpStatus: 400,
        body: { ok: false, error: "INVALID_SIGNATURE" },
      };
    }

    // Filter out callbacks belonging to unrelated placements when custom_data is provided.
    const customData = params.get("custom_data")?.trim() ?? "";
    if (customData && customData !== "platform_coins") {
      return {
        httpStatus: 200,
        body: { ok: true, ignored: true, reason: "non_platform_placement" },
      };
    }

    // AdMob Console "Verify URL" test pings pass a valid signature without a numeric appUserId.
    const userId = params.get("user_id")?.trim() ?? "";
    if (!/^[1-9]\d*$/.test(userId)) {
      return {
        httpStatus: 200,
        body: { ok: true, verified: true, testPing: true },
      };
    }

    const transactionId = params.get("transaction_id")?.trim() ?? "";
    if (!transactionId) {
      return {
        httpStatus: 400,
        body: { ok: false, error: "MISSING_TRANSACTION_ID" },
      };
    }

    if (this.processedTxIds.has(transactionId)) {
      return {
        httpStatus: 200,
        body: { ok: true, duplicate: true },
      };
    }

    if (!this.adsAppKey) {
      return {
        httpStatus: 503,
        body: { ok: false, error: "ADS_APP_KEY_UNCONFIGURED" },
      };
    }

    if (!this.adsPrivateKey) {
      return {
        httpStatus: 503,
        body: { ok: false, error: "ADS_PRIVATE_KEY_UNCONFIGURED" },
      };
    }

    const rewardRaw = Number.parseInt(params.get("reward_amount") ?? "", 10);
    const rewards =
      Number.isInteger(rewardRaw) && rewardRaw > 0
        ? rewardRaw
        : this.defaultRewardAmount;

    const timestamp = params.get("timestamp")?.trim() || String(this.nowImpl());
    const signature = crypto
      .createHash("md5")
      .update(`${timestamp}${transactionId}${userId}${rewards}${this.adsPrivateKey}`)
      .digest("hex");

    const targetUrl = new URL(this.adsRewardUrl);
    targetUrl.searchParams.set("appUserId", userId);
    targetUrl.searchParams.set("rewards", String(rewards));
    targetUrl.searchParams.set("eventId", transactionId);
    targetUrl.searchParams.set("appKey", this.adsAppKey);
    targetUrl.searchParams.set("timestamp", timestamp);
    targetUrl.searchParams.set("signature", signature);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const upstream = await this.fetchImpl(targetUrl.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });

      if (!upstream.ok) {
        const snippet = (await upstream.text().catch(() => ""))
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 160);
        console.warn(
          `AdMob SSV upstream ads-reward failed: status=${upstream.status} tx=${transactionId} user=${userId} msg=${snippet}`
        );
        return {
          httpStatus: 502,
          body: {
            ok: false,
            error: "UPSTREAM_REWARD_FAILED",
            upstreamStatus: upstream.status,
          },
        };
      }

      this.rememberTransaction(transactionId);
      return {
        httpStatus: 200,
        body: { ok: true, credited: true, rewards },
      };
    } catch {
      return {
        httpStatus: 502,
        body: { ok: false, error: "UPSTREAM_UNAVAILABLE" },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private rememberTransaction(txId: string): void {
    if (this.processedTxIds.size >= this.maxProcessedTransactions) {
      const oldest = this.processedTxIds.values().next().value;
      if (oldest !== undefined) this.processedTxIds.delete(oldest);
    }
    this.processedTxIds.add(txId);
  }

  private verifyEcdsa(pem: string, message: string, signature: Buffer): boolean {
    try {
      const verifier = crypto.createVerify("sha256");
      verifier.update(message);
      verifier.end();
      return verifier.verify(pem, signature);
    } catch {
      return false;
    }
  }

  private async getVerifierPem(keyId: number): Promise<string | null> {
    const now = this.nowImpl();
    const cacheExpired =
      this.cachedKeys.size === 0 || now - this.keysFetchedAtMs >= this.keysCacheTtlMs;

    if (!cacheExpired) {
      const cached = this.cachedKeys.get(keyId);
      if (cached) return cached;
    }

    await this.refreshKeys();
    return this.cachedKeys.get(keyId) ?? null;
  }

  private async refreshKeys(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.verifierKeysUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) return;
      const json = (await res.json()) as { keys?: AdmobVerifierKey[] };
      if (!Array.isArray(json.keys)) return;
      const next = new Map<number, string>();
      for (const entry of json.keys) {
        if (
          entry &&
          typeof entry.keyId === "number" &&
          typeof entry.pem === "string" &&
          entry.pem.includes("PUBLIC KEY")
        ) {
          next.set(entry.keyId, entry.pem);
        }
      }
      if (next.size > 0) {
        this.cachedKeys = next;
        this.keysFetchedAtMs = this.nowImpl();
      }
    } catch {
      // Keep existing cache if refresh fails.
    } finally {
      clearTimeout(timer);
    }
  }
}
