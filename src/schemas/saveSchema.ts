import { z } from "zod";

export const STAGE_COUNT = 60;
export const ADVENTURE_MAX_SCORE = 100_000;
export const SWARM_SERVER_MAX_SCORE = 10_000_000;
export const MAX_COINS = 999_999;
export const FREE_COINS_DAILY_CAP = 5;

export const WEAPON_KEYS = ["basic", "rapid", "power", "wide"] as const;
export const MISSION_KEYS = ["kills_50", "levels_3", "sprays_5"] as const;
export const DAILY_KEYS = ["kills", "wins", "sprays"] as const;

const weaponKeySchema = z.enum(WEAPON_KEYS);
const missionKeySchema = z.enum(MISSION_KEYS);
const dailyKeySchema = z.enum(DAILY_KEYS);

export const saveDataSchema = z.object({
  adventure: z.object({
    stars: z.array(z.number().int().min(0).max(3)).length(STAGE_COUNT),
    bestScore: z.number().int().min(0).max(ADVENTURE_MAX_SCORE),
  }),
  swarm: z.object({
    bestScore: z.number().int().min(0).max(SWARM_SERVER_MAX_SCORE),
  }),
  arsenal: z.object({
    coins: z.number().int().min(0).max(MAX_COINS),
    ownedWeapons: z.array(weaponKeySchema).max(WEAPON_KEYS.length),
    equippedWeapon: weaponKeySchema,
    upgradeRanks: z.object({
      basic: z.number().int().min(1).max(3),
      rapid: z.number().int().min(1).max(3),
      power: z.number().int().min(1).max(3),
      wide: z.number().int().min(1).max(3),
    }),
  }),
  missions: z.object({
    kills: z.number().int().min(0).max(50),
    shots: z.number().int().min(0).max(5),
    claimed: z.array(missionKeySchema).max(MISSION_KEYS.length),
  }),
  daily: z.object({
    day: z.number().int().min(-1).max(1_000_000),
    kills: z.number().int().min(0).max(20),
    wins: z.number().int().min(0).max(2),
    sprays: z.number().int().min(0).max(30),
    claimed: z.array(dailyKeySchema).max(DAILY_KEYS.length),
  }),
  monetization: z.object({
    removeAdsOwned: z.boolean(),
    freeCoinsDay: z.number().int().min(-1).max(1_000_000),
    freeCoinsCount: z.number().int().min(0).max(FREE_COINS_DAILY_CAP),
  }),
});

export const putSaveRequestSchema = z.object({
  schemaVersion: z.literal(1),
  baseRevision: z.number().int().min(0),
  device: z.object({
    platform: z.enum(["android", "ios"]),
    appVersion: z.string().trim().min(1).max(32),
  }),
  data: saveDataSchema,
});

export type SaveData = z.infer<typeof saveDataSchema>;
export type PutSaveRequest = z.infer<typeof putSaveRequestSchema>;

/** Enforces the exact invariants used by the shared Kotlin/Swift domain models. */
export function normalizeSaveData(raw: SaveData): SaveData {
  let seenGap = false;
  const stars = raw.adventure.stars.map((s) => {
    if (s === 0) seenGap = true;
    return seenGap ? 0 : Math.min(3, Math.max(0, s));
  });

  const ownedSet = new Set<(typeof WEAPON_KEYS)[number]>(raw.arsenal.ownedWeapons);
  ownedSet.add("basic");
  const ownedWeapons = WEAPON_KEYS.filter((k) => ownedSet.has(k));
  const equippedWeapon = ownedSet.has(raw.arsenal.equippedWeapon)
    ? raw.arsenal.equippedWeapon
    : "basic";

  const upgradeRanks = {
    basic: ownedSet.has("basic") ? raw.arsenal.upgradeRanks.basic : 1,
    rapid: ownedSet.has("rapid") ? raw.arsenal.upgradeRanks.rapid : 1,
    power: ownedSet.has("power") ? raw.arsenal.upgradeRanks.power : 1,
    wide: ownedSet.has("wide") ? raw.arsenal.upgradeRanks.wide : 1,
  };

  const missionsClaimed = Array.from(new Set(raw.missions.claimed)).sort();
  const dailyClaimed = Array.from(new Set(raw.daily.claimed)).sort();

  return {
    adventure: { stars, bestScore: raw.adventure.bestScore },
    swarm: { bestScore: raw.swarm.bestScore },
    arsenal: {
      coins: raw.arsenal.coins,
      ownedWeapons,
      equippedWeapon,
      upgradeRanks,
    },
    missions: {
      kills: raw.missions.kills,
      shots: raw.missions.shots,
      claimed: missionsClaimed,
    },
    daily: {
      day: raw.daily.day,
      kills: raw.daily.kills,
      wins: raw.daily.wins,
      sprays: raw.daily.sprays,
      claimed: dailyClaimed,
    },
    monetization: {
      removeAdsOwned: raw.monetization.removeAdsOwned,
      freeCoinsDay: raw.monetization.freeCoinsDay,
      freeCoinsCount: raw.monetization.freeCoinsCount,
    },
  };
}
