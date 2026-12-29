-- CreateTable
CREATE TABLE `mosquito_player_saves` (
    `oidc_sub` VARCHAR(191) NOT NULL,
    `schema_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    `revision` INT UNSIGNED NOT NULL DEFAULT 1,
    `save_data` JSON NOT NULL,
    `coins` INT UNSIGNED NOT NULL DEFAULT 0,
    `completed_stages` TINYINT UNSIGNED NOT NULL DEFAULT 0,
    `adventure_best_score` INT UNSIGNED NOT NULL DEFAULT 0,
    `swarm_best_score` INT UNSIGNED NOT NULL DEFAULT 0,
    `remove_ads_owned` BOOLEAN NOT NULL DEFAULT false,
    `last_platform` VARCHAR(16) NULL,
    `last_app_version` VARCHAR(32) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    INDEX `idx_mosquito_saves_swarm_best`(`swarm_best_score`),
    INDEX `idx_mosquito_saves_updated_at`(`updated_at`),
    PRIMARY KEY (`oidc_sub`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
