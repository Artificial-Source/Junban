CREATE TABLE `reminder_occurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`scheduled_at` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`claim_owner` text,
	`claim_expires_at` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`delivered_at` text,
	`delivered_channel` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `reminder_occurrences_status` CHECK (`status` IN ('pending', 'claimed', 'delivered', 'cancelled')),
	CONSTRAINT `reminder_occurrences_attempts` CHECK (`attempts` >= 0),
	CONSTRAINT `reminder_occurrences_claim_state` CHECK ((`status` = 'claimed' AND `claim_owner` IS NOT NULL AND `claim_expires_at` IS NOT NULL) OR (`status` <> 'claimed' AND `claim_owner` IS NULL AND `claim_expires_at` IS NULL)),
	CONSTRAINT `reminder_occurrences_delivery_state` CHECK ((`status` = 'delivered' AND `delivered_at` IS NOT NULL AND `delivered_channel` IS NOT NULL) OR (`status` <> 'delivered' AND `delivered_at` IS NULL AND `delivered_channel` IS NULL)),
	CONSTRAINT `reminder_occurrences_owner_length` CHECK (`claim_owner` IS NULL OR (length(`claim_owner`) BETWEEN 1 AND 128)),
	CONSTRAINT `reminder_occurrences_channel_length` CHECK (`delivered_channel` IS NULL OR (length(`delivered_channel`) BETWEEN 1 AND 64)),
	CONSTRAINT `reminder_occurrences_error_length` CHECK (`last_error` IS NULL OR length(`last_error`) <= 1000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_reminder_occurrences_task_scheduled` ON `reminder_occurrences` (`task_id`,`scheduled_at`);
--> statement-breakpoint
CREATE INDEX `idx_reminder_occurrences_due` ON `reminder_occurrences` (`status`,`next_attempt_at`,`scheduled_at`);
--> statement-breakpoint
CREATE INDEX `idx_reminder_occurrences_claim_expiry` ON `reminder_occurrences` (`status`,`claim_expires_at`);
--> statement-breakpoint
CREATE INDEX `idx_reminder_occurrences_task_status` ON `reminder_occurrences` (`task_id`,`status`);
--> statement-breakpoint
CREATE TABLE `reminder_delivery_lease` (
	`scope` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `reminder_delivery_lease_scope` CHECK (`scope` = 'global'),
	CONSTRAINT `reminder_delivery_lease_owner_length` CHECK (length(`owner_id`) BETWEEN 1 AND 128)
);
