CREATE TABLE `operation_receipt_authority` (
	`scope` text PRIMARY KEY NOT NULL,
	`pruned_through_issued_at` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "operation_receipt_authority_scope" CHECK("operation_receipt_authority"."scope" = 'task-mutations'),
	CONSTRAINT "operation_receipt_authority_cutoff" CHECK("operation_receipt_authority"."pruned_through_issued_at" >= 0)
);
--> statement-breakpoint
CREATE TABLE `operation_receipts` (
	`operation` text NOT NULL,
	`identity` text NOT NULL,
	`identity_version` integer NOT NULL,
	`issued_at` integer NOT NULL,
	`fingerprint` text NOT NULL,
	`state` text NOT NULL,
	`result_json` text,
	`result_bytes` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`operation`, `identity`),
	CONSTRAINT "operation_receipts_identity_version" CHECK("operation_receipts"."identity_version" = 1),
	CONSTRAINT "operation_receipts_issued_at" CHECK("operation_receipts"."issued_at" >= 0),
	CONSTRAINT "operation_receipts_result_bytes" CHECK("operation_receipts"."result_bytes" >= 0),
	CONSTRAINT "operation_receipts_result_state" CHECK(("operation_receipts"."state" IN ('committed', 'persistence-pending') AND "operation_receipts"."result_json" IS NOT NULL) OR ("operation_receipts"."state" IN ('pending', 'retryable') AND "operation_receipts"."result_json" IS NULL AND "operation_receipts"."result_bytes" = 0))
);
--> statement-breakpoint
CREATE INDEX `idx_operation_receipts_retention` ON `operation_receipts` (`issued_at`,`operation`,`identity`);