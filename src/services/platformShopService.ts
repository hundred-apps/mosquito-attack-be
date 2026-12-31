import type { SaveStore } from "./saveService";

export const PLATFORM_WEAPON_PRICES = {
  rapid: 50,
  power: 120,
  wide: 200,
} as const;

export const PLATFORM_COIN_PACKS = {
  coins_small: { platformPrice: 10, gameCoins: 50 },
  coins_medium: { platformPrice: 25, gameCoins: 150 },
  coins_large: { platformPrice: 50, gameCoins: 350 },
} as const;

export type PurchasableWeaponKey = keyof typeof PLATFORM_WEAPON_PRICES;
export type PurchasableCoinPackKey = keyof typeof PLATFORM_COIN_PACKS;

const WEAPON_DISPLAY_NAMES: Record<PurchasableWeaponKey, string> = {
  rapid: "Rapid Blaster",
  power: "Power Blaster",
  wide: "Wide Blaster",
};

export interface PurchaseWeaponInput {
  oidcSub: string;
  accessToken: string;
  weaponKey: PurchasableWeaponKey;
  requestId: string;
}

export interface PurchaseCoinPackInput {
  oidcSub: string;
  accessToken: string;
  packKey: PurchasableCoinPackKey;
  requestId: string;
}

export type PurchaseWeaponResult =
  | {
      status: "ok";
      weaponKey: PurchasableWeaponKey;
      chargedAmount: number;
      remainingPoints: number | null;
    }
  | { status: "unconfigured" }
  | { status: "already_owned" }
  | { status: "insufficient_points"; message: string }
  | { status: "token_invalid" }
  | { status: "failed"; message: string };

export type PurchaseCoinPackResult =
  | {
      status: "ok";
      packKey: PurchasableCoinPackKey;
      gameCoins: number;
      chargedAmount: number;
      remainingPoints: number | null;
    }
  | { status: "unconfigured" }
  | { status: "insufficient_points"; message: string }
  | { status: "token_invalid" }
  | { status: "failed"; message: string };

type DeductResult =
  | { status: "ok"; remainingPoints: number | null }
  | { status: "unconfigured" }
  | { status: "insufficient_points"; message: string }
  | { status: "token_invalid" }
  | { status: "failed"; message: string };

export interface PlatformShopServiceOptions {
  saveService: SaveStore;
  pointDeductUrl?: string;
  pointBalanceUrl?: string;
  pointDeductKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function extractPointsFromJson(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  const data =
    obj.data && typeof obj.data === "object"
      ? (obj.data as Record<string, unknown>)
      : null;
  const candidates = [
    data?.point,
    data?.balance,
    data?.remainingPoints,
    data?.newBalance,
    obj.point,
    obj.balance,
    obj.remainingPoints,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
      return Math.floor(candidate);
    }
  }
  return null;
}

function extractMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const obj = body as Record<string, unknown>;
  for (const key of ["message", "error", "detail"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return fallback;
}

export class PlatformShopService {
  private readonly saveService: SaveStore;
  private readonly pointDeductUrl: string;
  private readonly pointBalanceUrl: string;
  private readonly pointDeductKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: PlatformShopServiceOptions) {
    this.saveService = options.saveService;
    this.pointDeductUrl =
      options.pointDeductUrl ?? "https://auth.togu.co.id/api/point-deduct";
    this.pointBalanceUrl =
      options.pointBalanceUrl ?? "https://auth.togu.co.id/api/point-balance";
    this.pointDeductKey = (options.pointDeductKey ?? "").trim();
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async purchaseWeapon(input: PurchaseWeaponInput): Promise<PurchaseWeaponResult> {
    if (!this.pointDeductKey) {
      return { status: "unconfigured" };
    }

    const amount = PLATFORM_WEAPON_PRICES[input.weaponKey];
    const existingSave = await this.saveService.getPlayerSave(input.oidcSub);
    const ownedWeapons = existingSave?.data?.arsenal?.ownedWeapons ?? [];
    if (ownedWeapons.includes(input.weaponKey)) {
      return { status: "already_owned" };
    }

    const description = `Mosquito Attack: Unlock ${WEAPON_DISPLAY_NAMES[input.weaponKey]}`;
    const deducted = await this.deductPlatformPoints(
      input.accessToken,
      amount,
      description,
      input.requestId
    );
    if (deducted.status !== "ok") return deducted;

    return {
      status: "ok",
      weaponKey: input.weaponKey,
      chargedAmount: amount,
      remainingPoints: deducted.remainingPoints,
    };
  }

  async purchaseCoinPack(input: PurchaseCoinPackInput): Promise<PurchaseCoinPackResult> {
    const pack = PLATFORM_COIN_PACKS[input.packKey];
    const description = `Mosquito Attack: Buy ${pack.gameCoins} Game Coins`;
    const deducted = await this.deductPlatformPoints(
      input.accessToken,
      pack.platformPrice,
      description,
      input.requestId
    );
    if (deducted.status !== "ok") return deducted;

    return {
      status: "ok",
      packKey: input.packKey,
      gameCoins: pack.gameCoins,
      chargedAmount: pack.platformPrice,
      remainingPoints: deducted.remainingPoints,
    };
  }

  private async deductPlatformPoints(
    accessToken: string,
    amount: number,
    description: string,
    requestId: string
  ): Promise<DeductResult> {
    if (!this.pointDeductKey) {
      return { status: "unconfigured" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(this.pointDeductUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "X-Point-Deduct-Key": this.pointDeductKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          amount,
          description,
          requestId,
        }),
        signal: controller.signal,
      });

      let parsed: unknown = null;
      const rawText = await response.text();
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = null;
        }
      }

      if (response.status === 401) {
        return { status: "token_invalid" };
      }

      const explicitSuccessFalse =
        parsed !== null &&
        typeof parsed === "object" &&
        (parsed as Record<string, unknown>).success === false;

      if (!response.ok || explicitSuccessFalse) {
        const message = extractMessage(
          parsed,
          `Platform point deduction failed (HTTP ${response.status}).`
        );
        const lower = message.toLowerCase();
        const looksInsufficient =
          response.status === 402 ||
          lower.includes("insufficient") ||
          lower.includes("tidak cukup") ||
          lower.includes("kurang") ||
          lower.includes("saldo") ||
          response.status === 400 ||
          response.status === 409 ||
          response.status === 422;
        if (
          looksInsufficient &&
          (lower.includes("point") ||
            lower.includes("coin") ||
            lower.includes("saldo") ||
            lower.includes("balance") ||
            lower.includes("insufficient") ||
            response.status === 402)
        ) {
          return { status: "insufficient_points", message };
        }
        return { status: "failed", message };
      }

      let remainingPoints = extractPointsFromJson(parsed);
      if (remainingPoints === null) {
        remainingPoints = await this.fetchCurrentBalanceQuietly(accessToken);
      }

      return { status: "ok", remainingPoints };
    } catch {
      return {
        status: "failed",
        message: "Unable to reach platform coin server. Please try again.",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchCurrentBalanceQuietly(accessToken: string): Promise<number | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await this.fetchImpl(this.pointBalanceUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const body = await res.json();
      return extractPointsFromJson(body);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
