-- DDL copied verbatim from migrate() at 9a5e192:crates/junban-storage/src/lib.rs.
-- The data is synthetic; requests and responses use that commit's CanonicalRequest,
-- TaskEvent and CommittedMutation shapes, including explicit nulls. No real profile.
CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );
CREATE TABLE app_state (
                singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                global_revision INTEGER NOT NULL CHECK (global_revision >= 0)
            );
            INSERT INTO app_state(singleton, global_revision) VALUES (1, 0);
            CREATE TABLE tasks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                due_date TEXT,
                status TEXT NOT NULL CHECK (status IN ('pending', 'completed')),
                completed_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                revision INTEGER NOT NULL CHECK (revision > 0)
            );
            CREATE TABLE operation_receipts (
                operation_id TEXT PRIMARY KEY,
                request_json TEXT NOT NULL,
                response_json TEXT NOT NULL
            );
            CREATE TABLE activity (
                id INTEGER PRIMARY KEY,
                revision INTEGER NOT NULL UNIQUE,
                operation_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                task_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE events (
                revision INTEGER PRIMARY KEY,
                event_type TEXT NOT NULL,
                operation_id TEXT NOT NULL,
                task_id TEXT NOT NULL,
                task_json TEXT,
                occurred_at TEXT NOT NULL
            );

INSERT INTO schema_migrations(version, applied_at) VALUES (1, '2026-07-28T12:00:00Z');
WITH history(revision, operation_id, task_id, action, kind, title, due_date, status,
             completed_at, created_at, occurred_at) AS (
    VALUES
    (1, '22222222-2222-7222-8222-222222222221', '11111111-1111-7111-8111-111111111111',
     'create', 'created', 'Original title', '2026-07-28', 'pending', NULL,
     '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z'),
    (2, '22222222-2222-7222-8222-222222222222', '11111111-1111-7111-8111-111111111111',
     'replace', 'replaced', 'Renamed task', NULL, 'pending', NULL,
     '2026-07-28T12:00:00Z', '2026-07-28T12:00:01Z'),
    (3, '22222222-2222-7222-8222-222222222223', '11111111-1111-7111-8111-111111111111',
     'complete', 'completed', 'Renamed task', NULL, 'completed', '2026-07-28T12:00:02Z',
     '2026-07-28T12:00:00Z', '2026-07-28T12:00:02Z'),
    (4, '22222222-2222-7222-8222-222222222224', '11111111-1111-7111-8111-111111111111',
     'uncomplete', 'uncompleted', 'Renamed task', NULL, 'pending', NULL,
     '2026-07-28T12:00:00Z', '2026-07-28T12:00:03Z'),
    (5, '22222222-2222-7222-8222-222222222225', '11111111-1111-7111-8111-111111111112',
     'create', 'created', 'Deleted later', NULL, 'pending', NULL,
     '2026-07-28T12:00:04Z', '2026-07-28T12:00:04Z'),
    (6, '22222222-2222-7222-8222-222222222226', '11111111-1111-7111-8111-111111111112',
     'delete', 'deleted', NULL, NULL, NULL, NULL,
     '2026-07-28T12:00:04Z', '2026-07-28T12:00:05Z')
)
INSERT INTO events(revision, event_type, operation_id, task_id, task_json, occurred_at)
SELECT revision, 'task.' || kind, operation_id, task_id,
       CASE WHEN action != 'delete' THEN json_object(
           'id', task_id, 'title', title, 'due_date', due_date, 'status', status,
           'completed_at', completed_at, 'created_at', created_at, 'updated_at', occurred_at,
           'revision', revision
       ) END,
       occurred_at
FROM history;

INSERT INTO operation_receipts(operation_id, request_json, response_json)
SELECT operation_id,
       CASE event_type
           WHEN 'task.created' THEN json_object(
               'action', 'create', 'title', json_extract(task_json, '$.title'),
               'due_date', json_extract(task_json, '$.due_date'))
           WHEN 'task.replaced' THEN json_object(
               'action', 'replace', 'task_id', task_id, 'title', json_extract(task_json, '$.title'),
               'due_date', json_extract(task_json, '$.due_date'))
           ELSE json_object('action', CASE event_type
               WHEN 'task.completed' THEN 'complete'
               WHEN 'task.uncompleted' THEN 'uncomplete'
               WHEN 'task.deleted' THEN 'delete'
           END, 'task_id', task_id)
       END,
       json_object('task', json(task_json), 'event', json_object(
           'revision', revision, 'operation_id', operation_id, 'kind', substr(event_type, 6),
           'task_id', task_id, 'task', json(task_json), 'occurred_at', occurred_at))
FROM events;

INSERT INTO activity(revision, operation_id, kind, task_id, created_at)
SELECT revision, operation_id, event_type, task_id, occurred_at FROM events;
INSERT INTO tasks(id, title, due_date, status, completed_at, created_at, updated_at, revision)
VALUES ('11111111-1111-7111-8111-111111111111', 'Renamed task', NULL, 'pending', NULL,
        '2026-07-28T12:00:00Z', '2026-07-28T12:00:03Z', 4);
UPDATE app_state SET global_revision = 6 WHERE singleton = 1;
