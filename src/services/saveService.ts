import { Prisma, type PrismaClient } from "@prisma/client";
import {
  normalizeSaveData,
  type PutSaveRequest,
  type SaveData,
} from "../schemas/saveSchema";

export interface SaveEnvelope {
  schemaVersion: number;
  revision: number;
  updatedAt: string;
  data: SaveData;
}

export type PutSaveResult =
  | { status: "created"; save: SaveEnvelope }
  | { status: "updated"; save: SaveEnvelope }
  | { status: "conflict"; serverSave: SaveEnvelope | null };

export interface SaveStore {
  getPlayerSave(oidcSub: string): Promise<SaveEnvelope | null>;
  putPlayerSave(oidcSub: string, input: PutSaveRequest): Promise<PutSaveResult>;
  deletePlayerSave(oidcSub: string): Promise<void>;
}

export function projectColumns(data: SaveData) {
  return {
    coins: data.arsenal.coins,
    completedStages: data.adventure.stars.filter((s) => s > 0).length,
    adventureBestScore: data.adventure.bestScore,
    swarmBestScore: data.swarm.bestScore,
    removeAdsOwned: data.monetization.removeAdsOwned,
  };
}

function toEnvelope(row: {
  schemaVersion: number;
  revision: number;
  updatedAt: Date;
  saveData: Prisma.JsonValue;
}): SaveEnvelope {
  return {
    schemaVersion: row.schemaVersion,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
    data: row.saveData as unknown as SaveData,
  };
}

export class PrismaSaveService implements SaveStore {
  constructor(private readonly prisma: PrismaClient) {}

  async getPlayerSave(oidcSub: string): Promise<SaveEnvelope | null> {
    const row = await this.prisma.mosquitoPlayerSave.findUnique({
      where: { oidcSub },
    });
    return row ? toEnvelope(row) : null;
  }

  async putPlayerSave(
    oidcSub: string,
    input: PutSaveRequest
  ): Promise<PutSaveResult> {
    const normalized = normalizeSaveData(input.data);

    if (input.baseRevision === 0) {
      try {
        const created = await this.prisma.mosquitoPlayerSave.create({
          data: {
            oidcSub,
            schemaVersion: input.schemaVersion,
            revision: 1,
            saveData: normalized as unknown as Prisma.InputJsonValue,
            ...projectColumns(normalized),
            lastPlatform: input.device.platform,
            lastAppVersion: input.device.appVersion,
          },
        });
        return { status: "created", save: toEnvelope(created) };
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          const latest = await this.getPlayerSave(oidcSub);
          return { status: "conflict", serverSave: latest };
        }
        throw error;
      }
    }

    const existing = await this.prisma.mosquitoPlayerSave.findUnique({
      where: { oidcSub },
      select: { revision: true, removeAdsOwned: true },
    });

    if (!existing || existing.revision !== input.baseRevision) {
      const latest = await this.getPlayerSave(oidcSub);
      return { status: "conflict", serverSave: latest };
    }

    // Client PUT must never downgrade an active removeAdsOwned entitlement.
    const mergedData: SaveData = {
      ...normalized,
      monetization: {
        ...normalized.monetization,
        removeAdsOwned: existing.removeAdsOwned || normalized.monetization.removeAdsOwned,
      },
    };

    const updatedCount = await this.prisma.mosquitoPlayerSave.updateMany({
      where: { oidcSub, revision: input.baseRevision },
      data: {
        schemaVersion: input.schemaVersion,
        revision: { increment: 1 },
        saveData: mergedData as unknown as Prisma.InputJsonValue,
        ...projectColumns(mergedData),
        lastPlatform: input.device.platform,
        lastAppVersion: input.device.appVersion,
      },
    });

    if (updatedCount.count === 0) {
      const latest = await this.getPlayerSave(oidcSub);
      return { status: "conflict", serverSave: latest };
    }

    const latest = await this.getPlayerSave(oidcSub);
    if (!latest) return { status: "conflict", serverSave: null };
    return { status: "updated", save: latest };
  }

  async deletePlayerSave(oidcSub: string): Promise<void> {
    await this.prisma.mosquitoPlayerSave.deleteMany({ where: { oidcSub } });
  }
}
