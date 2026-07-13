# AI Subsystem

This document describes the internal AI architecture in `src/ai/`. It is intended for Junban contributors working on chat, providers, tool calling, and voice integration.

The goal of the subsystem is consistent across the codebase:

- AI is optional
- Provider integrations are swappable
- Tool calls act on the same core services and data model as the rest of the app
- Browser startup should not eagerly load unnecessary AI runtime code

## Main Responsibilities

The AI subsystem covers four main areas:

- Chat session management
- Provider registration and execution
- Tool registration and execution
- Voice provider infrastructure

At a high level:

```text
User chat or voice input -> chat session -> pipeline -> provider executor -> tool calls -> core services -> storage
```

## Layout

```text
src/ai/
  chat.ts                 In-memory chat sessions, persistence, and manager
  chat-application.ts     Shared provider/session factory and chat start/switch use cases
  chat-sessions.ts        Durable persisted-session application service
  configuration.ts        Atomic AI configuration application service
  memories.ts             Durable AI-memory application service and schemas
  background-work.ts      Runtime tracking for memory extraction and other background writes
  durable-mutations.ts    Flush/retry coordinator for direct-service mutations
  chat-prompts.ts         System-prompt construction and local-provider tool limits
  message-utils.ts        Message serialization helpers
  errors.ts               Provider error classification
  model-discovery.ts      Provider-backed model discovery helpers
  provider.ts             Browser/default async provider registry factory
  provider-node.ts        Node provider registry factory
  tool-registry.ts        Built-in tool registration
  types.ts                Shared AI types

  core/
    context.ts            Pipeline execution context
    pipeline.ts           Middleware pipeline
    middleware.ts         Timeout/logging/capability middleware
    capabilities.ts       Capability descriptors

  provider/
    interface.ts          Provider and executor interfaces
    registry.ts           Provider registry
    adapters/             Built-in provider adapters

  tools/
    registry.ts           Tool registry
    types.ts              Tool types and tool context
    builtin/              Built-in tool registration modules

  voice/
    interface.ts          STT/TTS interfaces
    registry.ts           Voice provider registry
    provider.ts           Default voice registry setup
    adapters/             Built-in voice providers
```

## Chat Layer

`src/ai/chat.ts` is the main orchestration file for conversational AI.

It owns:

- Chat session state
- Message persistence and restoration
- The LLM/tool loop
- Conversation compaction when context gets too large
- Local-provider tool limiting
- Streaming timeout protection

Important behaviors in the current implementation:

- Sessions serialize each user-message admission, persistence boundary, provider run, and tool loop as one turn, so an earlier provider never sees a later queued user message.
- Long conversations can be compacted into a summary while keeping recent turns.
- Local providers use a reduced tool set via `LOCAL_PROVIDER_TOOLS`.
- Tool-call loops are bounded and guarded against repeated call signatures.
- Persisted messages are restored through message utility helpers rather than trusting raw stored payloads.

Related files:

- `src/ai/chat-sessions.ts`
- `src/ai/chat-prompts.ts`
- `src/ai/message-utils.ts`

`ChatSessionService` is the mutation boundary for session list metadata, title validation, composite message/title deletion, active-session clearing, new/switch invalidation, and canonical mutation outcomes. Direct mutations await the sql.js flush before emitting `ai-session:change`. Every foreground stream and extraction writer is registered by session ID, even if `startNew` or `switch` has detached its `ChatSession` from `ChatManager`. Deletion synchronously advances a per-session generation and installs a tombstone only after the request identity/payload has been claimed. That invalidates pending activation leases and rejects late writer registration before deletion blocks scoped work, retires existing writers, drains streams through their terminal flush, and deletes messages/title together. A definitely pre-publication persistence failure may restore the in-memory session; a published or ambiguous failure never reactivates it. Successful deletion leaves the tombstone in place so stale switches and references cannot recreate it.

`AiChatApplicationService` owns the complete provider-bound chat start, latest restore, and session switch path. It normalizes stored auth type, reads encrypted credentials, validates stored base URLs, creates the executor and tool context, constructs/restores the session, and activates it. Chat sends with an explicit request identity carry a payload fingerprint. Concurrent same-identity duplicates subscribe to one in-flight event buffer and therefore share exactly one provider/tool execution and one assistant persistence path; requests without an identity are assigned a unique one and intentional identical messages remain distinct. Completed streams stay replayable in a bounded least-recently-used cache. Reusing a retained identity with changed message/options returns `CONFLICT` before provider, tool, or persistence work. Each distinct turn admits and persists its user message only when the preceding turn has completed. Failed pre-provider admission releases its lifecycle reservation; a retry must reacquire acceptance, so quiescence is respected without duplicating an already admitted user row. If the terminal whole-image flush fails, an interleaved successful flush can settle the retained stream without rerunning side effects. Session switches are serialized and return immediately when the target is already active; source-memory extraction is registered only after a generation-validated activation succeeds. Hono, Vite inline, and packaged direct adapters call this same use case rather than reconstructing provider sessions themselves.

`AiMemoryService` owns memory category/content/ID validation, create/update/delete/delete-all transactions, canonical row/change outcomes, and post-commit `ai-memory:change` invalidations. Memories, session mutations, and configuration updates claim a bounded stable identity plus payload fingerprint before asynchronous preparation or mutation work. Exact concurrent/retry callers join or replay one outcome; changed-payload identity reuse returns `CONFLICT`. Completed outcomes remain available until deterministic bounded eviction, so fail A -> succeed B -> retry A cannot repeat writes, overwrite B, or publish duplicate invalidations. Memory tool calls receive and await this service in `ToolContext`; they no longer mutate `IStorage` directly. The same service is wired into Node, browser/Tauri, and MCP tool contexts.

`AiConfigurationService` validates and normalizes the full update, prepares every encrypted secret before writing, commits provider/model/base-URL/auth/credential-reference settings in one transaction, then emits one redacted `setting:change` invalidation (`key: "ai_config"`) after durable success. Provider-bound in-memory chat is invalidated at that same post-commit boundary. Configuration reads expose only credential-presence booleans, never secret values.

## Provider Layer

The provider layer separates provider registration from runtime execution.

Key files:

- `src/ai/provider/interface.ts`
- `src/ai/provider/registry.ts`
- `src/ai/provider-node.ts`
- `src/ai/provider.ts`

### Provider model

Providers register a plugin-like definition that can:

- describe display and configuration metadata
- create an executor for a concrete config
- discover models
- optionally load or unload models for local runtimes

Executors are the runtime objects that actually process requests.

### Runtime split

There are separate registry factories for Node and browser-style startup:

- `provider-node.ts` registers built-ins for Node paths
- `provider.ts` lazy-loads provider modules for browser/Tauri paths

This keeps the browser startup bundle lighter while preserving the same logical provider surface.

### Built-in providers

Built-in adapters live in `src/ai/provider/adapters/`.

The exact provider list may change over time, so this doc does not treat the set as canonical metadata. Check the adapter directory and the registry factories for the current built-ins.

### Base URL policy

Provider base URLs are a network egress boundary because provider adapters may attach AI API keys or OAuth tokens to outbound requests. User-provided and stored base URLs are validated both when configuration is saved and immediately before model discovery, model load/unload, or chat execution.

Allowed targets are local provider loopback URLs (`localhost`, `127.0.0.1`, `::1`) and known built-in cloud provider domains/subdomains. HTTP is accepted only for loopback local-provider URLs; cloud-provider hosts require HTTPS. Current cloud-provider host allowlist: `openai.com`, `anthropic.com`, `openrouter.ai`, `groq.com`, `dashscope.aliyuncs.com`, `api.deepseek.com`, `generativelanguage.googleapis.com`, `api.moonshot.cn`, `api.mistral.ai`, and `open.bigmodel.cn`. The policy rejects credentials in URLs, non-HTTP(S) schemes, wildcard/private/link-local addresses, `.local`/`.internal` hostnames, and arbitrary domains.

The Hono API path, Vite inline API path, and frontend direct-services path apply the same policy before persisting `ai_base_url` or using a stored base URL for model discovery/load/unload/chat execution. All three configuration adapters call `AiConfigurationService`: full-payload validation and asynchronous encryption finish before its atomic transaction, so an invalid value, encryption failure, or settings-write failure cannot leave a partial provider change. The shared inferred `AiConfigUpdate` contract accepts `baseUrl: null` to clear an override and restricts `authType` to `api-key | oauth`; flattened Zod details are preserved on validation failures. Stored provider secrets use the shared encrypted-settings helpers, which write new `enc:v2` values and continue to read legacy envelopes for migration.

Provider names in HTTP model discovery/load routes are path-encoded by the frontend and decoded by both Hono and Vite inline API handlers before registry/model-discovery lookup. This keeps plugin-scoped provider names containing reserved characters, such as `pluginId:name`, consistent across transports.

## Pipeline Layer

The pipeline lives in `src/ai/core/`.

Purpose:

- Normalize execution flow around providers
- Apply middleware consistently
- Carry provider capabilities and request metadata through execution

Key files:

- `context.ts` defines the execution context and result shape
- `pipeline.ts` composes middleware around provider execution
- `middleware.ts` contains built-in middleware such as capability guards and timeouts
- `capabilities.ts` defines provider/model capability descriptors

The pipeline should remain thin and transport-agnostic. Chat sessions decide when to run it; providers decide how to execute; middleware adds cross-cutting behavior.

## Tool Layer

The tool system lives in `src/ai/tools/`.

It is responsible for:

- registering tool definitions
- executing tool calls with access to Junban services
- keeping tool behavior aligned with normal app behavior

The registry entry point for built-ins is `src/ai/tool-registry.ts`.

Operational guardrails in `src/ai/tools/registry.ts`:

- every returned tool call is checked against the effective advertised set immediately before registry execution; registered-but-unadvertised calls are denied
- memory extraction receives a deny-by-default registry facade exposing only `save_memory` and `recall_memories`, so it cannot invoke destructive memory, task, or plugin tools even if a provider hallucinates them
- tool execution is time-bounded (default 15 seconds) so a stuck tool cannot block a chat run forever
- tool arguments are validated against the registered JSON Schema before execution, preserving JSON Schema's default open-object semantics unless `additionalProperties: false` is declared
- plugin-contributed tools are registered under plugin-scoped names (`<pluginId>__<toolName>`) to avoid collisions with built-ins or other plugins
- registries support explicit `clear()` for teardown/reset paths

Design rule:

- AI tools should call shared domain/application services and use the same validation, transaction, outcome, and event rules as the UI, API, CLI, MCP, and plugins. Raw storage remains available for read-heavy context gathering and chat-message persistence internals, not memory mutation tools.

That keeps task/project mutations consistent regardless of how they were initiated.

Reminder tools (`set_reminder`, `snooze_reminder`, `dismiss_reminder`) continue to mutate the task through `TaskService`. `snooze_reminder` computes `max(now, existing remindAt) + minutes`, so an overdue reminder always moves into the future while a future reminder preserves relative scheduling. The task service normalizes offset/DST input and atomically materializes/cancels durable occurrences, so AI/MCP-originated edits have the same delivery identity and audit semantics as API/direct edits. AI tools do not acquire the global delivery-owner lease, claim due work, or report channel delivery; those authenticated application operations are reserved for delivery runtimes. `list_reminders` remains a task-oriented planning query, not an occurrence claim.

### Built-in tool categories

Built-in tools cover areas such as:

- task CRUD
- project and tag operations
- querying and filtering
- planning and review flows
- organization and analysis
- memory and estimation helpers

For the current list, inspect `src/ai/tools/builtin/` and `src/ai/tool-registry.ts`.

## Voice Layer

The voice subsystem lives in `src/ai/voice/`.

It provides:

- STT/TTS interfaces
- provider registry infrastructure
- default provider wiring
- browser, hosted, and local adapters

The frontend mounts voice features on demand through feature-scoped providers, while the backend/runtime code for voice stays in this subsystem.

See `docs/backend/VOICE.md` for the voice-specific reference.

## Error Handling

`src/ai/errors.ts` classifies provider and network failures into structured categories.

Design intent:

- surface actionable auth/config issues clearly
- mark retryable failures where appropriate
- keep provider-specific error quirks from leaking everywhere else in the codebase

## Model Discovery

`src/ai/model-discovery.ts` provides provider-backed model lookup and local-model lifecycle helpers.

This module exists so the UI and related integrations can query model availability without knowing provider internals.

## Browser Loading Strategy

The browser/Tauri path lazy-loads the AI runtime through `src/bootstrap-web-ai-runtime.ts`.

That runtime provides:

- `ChatManager`
- provider registry
- tool registry

The shared chat application service is also created lazily after this runtime loads. Separately, `AiBackgroundWorkTracker` is lightweight and lives with the application graph: a foreground send reserves acceptance before provider/context work, later binds that reservation to its session, and keeps it drain-visible through provider/tool execution and terminal persistence. Turn execution starts once admission is queued, even if the initiating stream is abandoned, while every failed start releases its reservation. Shutdown synchronously rejects ordinary new AI/storage work while the accepted send uses an AI-only lifecycle-authorized service/storage graph, drains accepted foreground and extraction writes, and performs the final persistence flush. Reversible cancellation resumes ordinary registration, after which failed sends may reacquire acceptance and resume. Extraction exposes only recall/save memory tools and does not persist its internal prompt or responses into chat history. The Node server runtime performs the same AI drain before plugin/event teardown.

This is an important startup optimization and should be preserved when expanding AI features.

## Design Constraints

When changing the AI subsystem:

1. Keep AI optional.
2. Reuse core services instead of inventing AI-only data paths.
3. Preserve the Node/browser provider split.
4. Avoid coupling provider-specific behavior into unrelated layers.
5. Keep tool registration centralized and auditable.
6. Treat long-running streams and tool loops defensively.

## Related Docs

- `docs/backend/VOICE.md`
- `docs/backend/CORE.md`
- `docs/frontend/CONTEXT.md`
- `docs/frontend/VIEWS.md`
- `docs/guides/ARCHITECTURE.md`

## 9+ remediation notes

- AI HTTP routes in both Hono and Vite inline mode use exact pathnames, decode each raw identifier once, validate config/model/chat/session/memory bodies with shared Zod schemas, and return the same canonical error code/details for malformed JSON, invalid URL encoding, validation, conflict, and internal failures.
- AI memory categories are limited at runtime to `preference`, `habit`, `context`, `instruction`, and `pattern`; invalid categories return a 400 response instead of being cast into storage.
- AI tool execution validates arguments against each registered tool's JSON Schema before invoking the executor, including nested bulk-operation payloads and open/dynamic object payloads allowed by `additionalProperties`.
