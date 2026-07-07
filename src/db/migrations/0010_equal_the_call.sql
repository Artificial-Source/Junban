PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT '#3b82f6' NOT NULL,
	`icon` text,
	`parent_id` text,
	`is_favorite` integer DEFAULT false NOT NULL,
	`view_style` text DEFAULT 'list' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
INSERT INTO `__new_projects` (`id`, `name`, `color`, `icon`, `parent_id`, `is_favorite`, `view_style`, `sort_order`, `archived`, `created_at`)
SELECT `id`, `name`, `color`, `icon`, `parent_id`, `is_favorite`, `view_style`, `sort_order`, `archived`, `created_at` FROM `projects`;--> statement-breakpoint
DROP TABLE `projects`;--> statement-breakpoint
ALTER TABLE `__new_projects` RENAME TO `projects`;--> statement-breakpoint
CREATE UNIQUE INDEX `projects_name_unique` ON `projects` (`name`);--> statement-breakpoint
CREATE TABLE `__new_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`priority` integer,
	`due_date` text,
	`due_time` integer DEFAULT false,
	`completed_at` text,
	`project_id` text,
	`recurrence` text,
	`parent_id` text,
	`remind_at` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`estimated_minutes` integer,
	`actual_minutes` integer,
	`deadline` text,
	`is_someday` integer DEFAULT false NOT NULL,
	`section_id` text,
	`dread_level` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`section_id`) REFERENCES `sections`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
INSERT INTO `__new_tasks` (`id`, `title`, `description`, `status`, `priority`, `due_date`, `due_time`, `completed_at`, `project_id`, `recurrence`, `parent_id`, `remind_at`, `sort_order`, `estimated_minutes`, `actual_minutes`, `deadline`, `is_someday`, `section_id`, `dread_level`, `created_at`, `updated_at`)
SELECT `id`, `title`, `description`, `status`, `priority`, `due_date`, `due_time`, `completed_at`, `project_id`, `recurrence`, `parent_id`, `remind_at`, `sort_order`, `estimated_minutes`, `actual_minutes`, `deadline`, `is_someday`, `section_id`, `dread_level`, `created_at`, `updated_at` FROM `tasks`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_key_check;--> statement-breakpoint
CREATE INDEX `idx_chat_messages_session_id` ON `chat_messages` (`session_id`);--> statement-breakpoint
CREATE INDEX `idx_task_tags_tag_id` ON `task_tags` (`tag_id`);--> statement-breakpoint
CREATE INDEX `idx_task_relations_related_task_id` ON `task_relations` (`related_task_id`);--> statement-breakpoint
CREATE INDEX `idx_task_templates_project_id` ON `task_templates` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_sections_project_id` ON `sections` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_task_activity_task_id` ON `task_activity` (`task_id`);--> statement-breakpoint
CREATE INDEX `idx_task_comments_task_id` ON `task_comments` (`task_id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_status` ON `tasks` (`status`);--> statement-breakpoint
CREATE INDEX `idx_tasks_project_id` ON `tasks` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_section_id` ON `tasks` (`section_id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_parent_id` ON `tasks` (`parent_id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_remind_at` ON `tasks` (`remind_at`);--> statement-breakpoint
CREATE INDEX `idx_tasks_due_date` ON `tasks` (`due_date`);