ALTER TABLE `tasks` ADD `recurrence_source_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tasks_recurrence_source_id` ON `tasks` (`recurrence_source_id`) WHERE `recurrence_source_id` IS NOT NULL;
