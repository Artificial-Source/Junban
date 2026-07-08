# Architecture Decision Records

This directory contains concise architecture decision records (ADRs) for durable Junban
architecture posture. ADRs record current decisions and guardrails; detailed operating
instructions remain in the subsystem docs linked from `docs/README.md`.

| ADR                                          | Subject                                                |
| -------------------------------------------- | ------------------------------------------------------ |
| [0001](0001-transport-strategy.md)           | Hono standalone and Vite inline API transport strategy |
| [0002](0002-web-sqljs-migration-strategy.md) | Web/sql.js migration strategy and parity guard         |
| [0003](0003-markdown-storage-guarantees.md)  | Markdown storage guarantees and recovery assumptions   |
| [0004](0004-plugin-isolation-roadmap.md)     | Plugin isolation trust model and roadmap posture       |
| [0005](0005-local-first-sync-posture.md)     | Local-first sync and non-sync posture                  |
