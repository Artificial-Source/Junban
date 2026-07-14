-- Retryable operation identities are durable but idle: they reserve no result
-- bytes until the same identity is admitted again. Before rebuilding the
-- constraint, deterministically retain only fresh, bounded legacy authority.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TEMP TABLE `__retained_operation_receipt_keys` (
  `operation` text NOT NULL,
  `identity` text NOT NULL,
  PRIMARY KEY (`operation`, `identity`)
);--> statement-breakpoint
INSERT INTO `__retained_operation_receipt_keys` (`operation`, `identity`)
WITH `classified` AS (
  SELECT
    `operation`,
    `identity`,
    `issued_at`,
    `updated_at`,
    `state`,
    CASE
      WHEN `state` = 'pending' THEN 33554432
      WHEN `state` = 'retryable' THEN 0
      ELSE `result_bytes`
    END
      + length(CAST(`operation` AS BLOB))
      + length(CAST(`identity` AS BLOB))
      + length(CAST(`fingerprint` AS BLOB))
      + length(CAST(`created_at` AS BLOB))
      + length(CAST(`updated_at` AS BLOB))
      + 128 AS `logical_storage_bytes`,
    length(CAST(json_object(
      'operation', `operation`,
      'identity', `identity`,
      'identityVersion', `identity_version`,
      'issuedAt', `issued_at`,
      'fingerprint', `fingerprint`,
      'state', `state`,
      'resultJson', `result_json`,
      'resultBytes', `result_bytes`,
      'reservedResultBytes', CASE WHEN `state` = 'retryable' THEN 0 ELSE `reserved_result_bytes` END,
      'createdAt', `created_at`,
      'updatedAt', `updated_at`
    ) AS BLOB))
      + CASE WHEN `state` = 'pending' THEN 67108928 ELSE 0 END
      AS `physical_storage_bytes`,
    CAST(strftime('%s', `updated_at`) AS INTEGER) AS `updated_epoch`
  FROM `operation_receipts`
),
`fresh` AS (
  SELECT *,
    SUM(CASE WHEN `state` IN ('pending', 'retryable', 'persistence-pending') THEN 1 ELSE 0 END)
      OVER (ORDER BY `updated_at` DESC, `issued_at` DESC, `operation` DESC, `identity` DESC) AS `unresolved_rank`
  FROM `classified`
  WHERE `updated_epoch` IS NOT NULL
    AND NOT (
      `state` IN ('pending', 'retryable', 'persistence-pending')
      AND (CAST(strftime('%s', 'now') AS INTEGER) - `updated_epoch`) * 1000 >= 86400000
    )
),
`bounded` AS (
  SELECT *,
    ROW_NUMBER() OVER (
      ORDER BY `issued_at` DESC, `operation` DESC, `identity` DESC
    ) AS `retention_rank`
  FROM `fresh`
  WHERE `state` NOT IN ('pending', 'retryable', 'persistence-pending') OR `unresolved_rank` <= 64
),
`capacity` AS (
  SELECT *,
    SUM(`logical_storage_bytes`) OVER (
      ORDER BY `issued_at` DESC, `operation` DESC, `identity` DESC
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS `cumulative_logical_bytes`,
    SUM(`physical_storage_bytes`) OVER (
      ORDER BY `issued_at` DESC, `operation` DESC, `identity` DESC
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS `cumulative_physical_bytes`
  FROM `bounded`
)
SELECT `operation`, `identity`
FROM `capacity`
WHERE `retention_rank` <= 512
  AND `cumulative_logical_bytes` <= 67108864
  AND `cumulative_physical_bytes` + `retention_rank` - 1 <= 135266304;--> statement-breakpoint
INSERT OR IGNORE INTO `operation_receipt_authority`
  (`scope`, `pruned_through_issued_at`, `updated_at`)
SELECT 'task-mutations', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (
  SELECT 1
  FROM `operation_receipts` AS `old_receipt`
  WHERE NOT EXISTS (
    SELECT 1 FROM `__retained_operation_receipt_keys` AS `retained`
    WHERE `retained`.`operation` = `old_receipt`.`operation`
      AND `retained`.`identity` = `old_receipt`.`identity`
  )
);--> statement-breakpoint
UPDATE `operation_receipt_authority`
SET
  `updated_at` = CASE
    WHEN COALESCE((
      SELECT MAX(`issued_at`)
      FROM `operation_receipts` AS `old_receipt`
      WHERE NOT EXISTS (
        SELECT 1 FROM `__retained_operation_receipt_keys` AS `retained`
        WHERE `retained`.`operation` = `old_receipt`.`operation`
          AND `retained`.`identity` = `old_receipt`.`identity`
      )
    ), `pruned_through_issued_at`) > `pruned_through_issued_at`
      THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ELSE `updated_at`
  END,
  `pruned_through_issued_at` = MAX(
    `pruned_through_issued_at`,
    COALESCE((
      SELECT MAX(`issued_at`)
      FROM `operation_receipts` AS `old_receipt`
      WHERE NOT EXISTS (
        SELECT 1 FROM `__retained_operation_receipt_keys` AS `retained`
        WHERE `retained`.`operation` = `old_receipt`.`operation`
          AND `retained`.`identity` = `old_receipt`.`identity`
      )
    ), `pruned_through_issued_at`)
  )
WHERE `scope` = 'task-mutations';--> statement-breakpoint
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
  PRIMARY KEY (`operation`, `identity`),
  CONSTRAINT "operation_receipts_identity_version" CHECK (`identity_version` = 1),
  CONSTRAINT "operation_receipts_issued_at" CHECK (`issued_at` >= 0),
  CONSTRAINT "operation_receipts_result_bytes" CHECK (`result_bytes` >= 0),
  CONSTRAINT "operation_receipts_reserved_result_bytes" CHECK (`reserved_result_bytes` >= 0 AND `reserved_result_bytes` <= 33554432),
  CONSTRAINT "operation_receipts_result_state" CHECK (
    (`state` IN ('committed', 'persistence-pending') AND `result_json` IS NOT NULL AND `reserved_result_bytes` = 0)
    OR (`state` = 'pending' AND `result_json` IS NULL AND `result_bytes` = 0 AND `reserved_result_bytes` = 33554432)
    OR (`state` = 'retryable' AND `result_json` IS NULL AND `result_bytes` = 0 AND `reserved_result_bytes` = 0)
  )
);--> statement-breakpoint
INSERT INTO `__new_operation_receipts`
  (`operation`, `identity`, `identity_version`, `issued_at`, `fingerprint`, `state`,
   `result_json`, `result_bytes`, `reserved_result_bytes`, `created_at`, `updated_at`)
SELECT
  `receipt`.`operation`,
  `receipt`.`identity`,
  `receipt`.`identity_version`,
  `receipt`.`issued_at`,
  `receipt`.`fingerprint`,
  `receipt`.`state`,
  `receipt`.`result_json`,
  `receipt`.`result_bytes`,
  CASE WHEN `receipt`.`state` = 'pending' THEN 33554432 ELSE 0 END,
  `receipt`.`created_at`,
  `receipt`.`updated_at`
FROM `operation_receipts` AS `receipt`
INNER JOIN `__retained_operation_receipt_keys` AS `retained`
  ON `retained`.`operation` = `receipt`.`operation`
 AND `retained`.`identity` = `receipt`.`identity`;--> statement-breakpoint
DROP TABLE `operation_receipts`;--> statement-breakpoint
ALTER TABLE `__new_operation_receipts` RENAME TO `operation_receipts`;--> statement-breakpoint
CREATE INDEX `idx_operation_receipts_retention`
  ON `operation_receipts` (`issued_at`, `operation`, `identity`);--> statement-breakpoint
DROP TABLE `__retained_operation_receipt_keys`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
