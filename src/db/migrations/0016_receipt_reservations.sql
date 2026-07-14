PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_operation_receipts` (
	`operation` text NOT NULL,
	`identity` text NOT NULL,
	`identity_version` integer NOT NULL,
	`issued_at` integer NOT NULL,
	`fingerprint` text NOT NULL,
	`state` text NOT NULL,
	`result_json` text,
	`result_bytes` integer DEFAULT 0 NOT NULL,
	`reserved_result_bytes` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`operation`, `identity`),
	CONSTRAINT "operation_receipts_identity_version" CHECK("__new_operation_receipts"."identity_version" = 1),
	CONSTRAINT "operation_receipts_issued_at" CHECK("__new_operation_receipts"."issued_at" >= 0),
	CONSTRAINT "operation_receipts_result_bytes" CHECK("__new_operation_receipts"."result_bytes" >= 0),
	CONSTRAINT "operation_receipts_reserved_result_bytes" CHECK("__new_operation_receipts"."reserved_result_bytes" >= 0 AND "__new_operation_receipts"."reserved_result_bytes" <= 33554432),
	CONSTRAINT "operation_receipts_result_state" CHECK(("__new_operation_receipts"."state" IN ('committed', 'persistence-pending') AND "__new_operation_receipts"."result_json" IS NOT NULL AND "__new_operation_receipts"."reserved_result_bytes" = 0) OR ("__new_operation_receipts"."state" IN ('pending', 'retryable') AND "__new_operation_receipts"."result_json" IS NULL AND "__new_operation_receipts"."result_bytes" = 0 AND "__new_operation_receipts"."reserved_result_bytes" = 33554432))
);
--> statement-breakpoint
INSERT INTO `__new_operation_receipts`("operation", "identity", "identity_version", "issued_at", "fingerprint", "state", "result_json", "result_bytes", "reserved_result_bytes", "created_at", "updated_at") SELECT "operation", "identity", "identity_version", "issued_at", "fingerprint", "state", "result_json", "result_bytes", CASE WHEN "state" IN ('pending', 'retryable') THEN 33554432 ELSE 0 END, "created_at", "updated_at" FROM `operation_receipts`;--> statement-breakpoint
DROP TABLE `operation_receipts`;--> statement-breakpoint
ALTER TABLE `__new_operation_receipts` RENAME TO `operation_receipts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_operation_receipts_retention` ON `operation_receipts` (`issued_at`,`operation`,`identity`);