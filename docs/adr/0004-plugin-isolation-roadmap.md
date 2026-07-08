# ADR 0004: Plugin Isolation Trust Model and Roadmap Posture

- Status: Accepted
- Date: 2026-07-08

## Context

Junban plugins extend commands, UI, settings, storage, AI, and task data through the
plugin API. Built-in extensions are trusted first-party code. Community plugins run in a
restricted Node `vm` context with permission-gated API access, local-only module loading,
runtime cleanup, and outbound network policy checks.

The current VM runtime reduces accidental host access but is not a strong isolation
boundary for hostile code.

## Decision

Document and treat community plugins as trusted local code until stronger isolation exists.
Permission checks, approval state, local confirmation markers, sandbox restrictions,
network policy, and unload cleanup remain required guardrails, but they must not be
marketed as sufficient for an untrusted plugin marketplace.

Before Junban can safely host untrusted community plugins, the architecture must add and
review stronger measures such as process/OS isolation, artifact signatures, publisher
provenance, and independent review.

## Consequences

- Code and docs must avoid over-claiming Node `vm` sandbox guarantees.
- Plugin infrastructure changes must preserve explicit permission gates and cleanup.
- The roadmap posture is a set of requirements before untrusted plugins, not a scheduled
  implementation commitment.
