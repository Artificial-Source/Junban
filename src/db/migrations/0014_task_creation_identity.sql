ALTER TABLE `tasks` ADD `creation_identity` text;
--> statement-breakpoint
ALTER TABLE `tasks` ADD `creation_fingerprint` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tasks_creation_identity` ON `tasks` (`creation_identity`) WHERE `creation_identity` IS NOT NULL;
