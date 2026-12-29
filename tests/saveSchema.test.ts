import { describe, expect, it } from "vitest";
import {
  ADVENTURE_MAX_SCORE,
  FREE_COINS_DAILY_CAP,
  MAX_COINS,
  STAGE_COUNT,
  normalizeSaveData,
  putSaveRequestSchema,
  type SaveData,
} from "../src/schemas/saveSchema";

function makeValidData(overrides: Partial<SaveData> = {}): SaveData {
  return {
    adventure: {
      stars: [3, 2, 1, ...Array(STAGE_COUNT - 3).fill(0)],
      bestScore: 1480,
    },
    swarm: {
      bestScore: 4155,
    },
    arsenal: {
      coins: 420,
      ownedWeapons: ["basic", "rapid"],
      equippedWeapon: "rapid",
      upgradeRanks: { basic: 1, rapid: 2, power: 1, wide: 1 },
    },
    missions: {
      kills: 50,
      shots: 5,
      claimed: ["kills_50", "sprays_5"],
    },
    daily: {
      day: 20816,
      kills: 14,
      wins: 1,
      sprays: 30,
      claimed: ["sprays"],
    },
    monetization: {
      removeAdsOwned: false,
      freeCoinsDay: 20816,
      freeCoinsCount: 2,
    },
    ...overrides,
  };
}

describe("saveSchema", () => {
  it("accepts a valid PUT payload", () => {
    const parsed = putSaveRequestSchema.safeParse({
      schemaVersion: 1,
      baseRevision: 0,
      device: { platform: "android", appVersion: "1.53.0" },
      data: makeValidData(),
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects invalid star counts, negative/excess coins, scores, weapons, and caps", () => {
    const badStars = makeValidData({
      adventure: { stars: [3, 2], bestScore: 100 },
    });
    expect(
      putSaveRequestSchema.safeParse({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "android", appVersion: "1.53.0" },
        data: badStars,
      }).success
    ).toBe(false);

    const negCoins = makeValidData({
      arsenal: { ...makeValidData().arsenal, coins: -10 },
    });
    expect(
      putSaveRequestSchema.safeParse({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "ios", appVersion: "1.53.0" },
        data: negCoins,
      }).success
    ).toBe(false);

    const tooManyCoins = makeValidData({
      arsenal: { ...makeValidData().arsenal, coins: MAX_COINS + 1 },
    });
    expect(
      putSaveRequestSchema.safeParse({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "ios", appVersion: "1.53.0" },
        data: tooManyCoins,
      }).success
    ).toBe(false);

    const tooHighBest = makeValidData({
      adventure: {
        stars: Array(STAGE_COUNT).fill(0),
        bestScore: ADVENTURE_MAX_SCORE + 1,
      },
    });
    expect(
      putSaveRequestSchema.safeParse({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "android", appVersion: "1.53.0" },
        data: tooHighBest,
      }).success
    ).toBe(false);

    const tooManyFreeCoins = makeValidData({
      monetization: {
        removeAdsOwned: false,
        freeCoinsDay: 20816,
        freeCoinsCount: FREE_COINS_DAILY_CAP + 1,
      },
    });
    expect(
      putSaveRequestSchema.safeParse({
        schemaVersion: 1,
        baseRevision: 0,
        device: { platform: "android", appVersion: "1.53.0" },
        data: tooManyFreeCoins,
      }).success
    ).toBe(false);

    const badWeapon = {
      schemaVersion: 1,
      baseRevision: 0,
      device: { platform: "android", appVersion: "1.53.0" },
      data: {
        ...makeValidData(),
        arsenal: { ...makeValidData().arsenal, equippedWeapon: "laser" },
      },
    };
    expect(putSaveRequestSchema.safeParse(badWeapon).success).toBe(false);

    const badMission = {
      schemaVersion: 1,
      baseRevision: 0,
      device: { platform: "android", appVersion: "1.53.0" },
      data: {
        ...makeValidData(),
        missions: { kills: 0, shots: 0, claimed: ["unknown_mission"] },
      },
    };
    expect(putSaveRequestSchema.safeParse(badMission).success).toBe(false);

    const badDaily = {
      schemaVersion: 1,
      baseRevision: 0,
      device: { platform: "android", appVersion: "1.53.0" },
      data: {
        ...makeValidData(),
        daily: { day: 20816, kills: 0, wins: 0, sprays: 0, claimed: ["bogus"] },
      },
    };
    expect(putSaveRequestSchema.safeParse(badDaily).success).toBe(false);

    const badPlatform = {
      schemaVersion: 1,
      baseRevision: 0,
      device: { platform: "web", appVersion: "1.53.0" },
      data: makeValidData(),
    };
    expect(putSaveRequestSchema.safeParse(badPlatform).success).toBe(false);

    const badSchemaVersion = {
      schemaVersion: 2,
      baseRevision: 0,
      device: { platform: "android", appVersion: "1.53.0" },
      data: makeValidData(),
    };
    expect(putSaveRequestSchema.safeParse(badSchemaVersion).success).toBe(false);
  });

  it("normalizes contiguous stars, weapon ownership/ranks, and claimed keys", () => {
    const raw: SaveData = {
      adventure: {
        stars: [3, 2, 0, 3, 2, ...Array(STAGE_COUNT - 5).fill(0)],
        bestScore: 500,
      },
      swarm: { bestScore: 1000 },
      arsenal: {
        coins: 250,
        ownedWeapons: ["power"], // missing basic
        equippedWeapon: "wide", // not owned -> fallback basic
        upgradeRanks: { basic: 2, rapid: 3, power: 2, wide: 3 },
      },
      missions: {
        kills: 50,
        shots: 5,
        claimed: ["sprays_5", "kills_50", "sprays_5"],
      },
      daily: {
        day: 20816,
        kills: 20,
        wins: 2,
        sprays: 30,
        claimed: ["wins", "kills", "wins"],
      },
      monetization: {
        removeAdsOwned: true,
        freeCoinsDay: 20816,
        freeCoinsCount: 3,
      },
    };

    const norm = normalizeSaveData(raw);
    expect(norm.adventure.stars.slice(0, 5)).toEqual([3, 2, 0, 0, 0]);
    expect(norm.arsenal.ownedWeapons).toEqual(["basic", "power"]);
    expect(norm.arsenal.equippedWeapon).toBe("basic");
    expect(norm.arsenal.upgradeRanks).toEqual({
      basic: 2,
      rapid: 1,
      power: 2,
      wide: 1,
    });
    expect(norm.missions.claimed).toEqual(["kills_50", "sprays_5"]);
    expect(norm.daily.claimed).toEqual(["kills", "wins"]);
  });
});
