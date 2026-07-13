CREATE INDEX `idx_reminder_occurrences_owner_claim` ON `reminder_occurrences` (`status`,`claim_owner`,`claim_expires_at`);
--> statement-breakpoint
CREATE INDEX `idx_reminder_occurrences_terminal_updated` ON `reminder_occurrences` (`status`,`updated_at`,`id`);
