# Ez_saas / Aegis -- working context

Recorded from planning sessions. Treat every item as unverified until a
primary source or a running prototype confirms it.

## Architecture direction

- Vibe-Stack architectural blueprints drive the platform design.
- The project tracker (CSV) is the source of truth for status, priority and
  dependencies.
- Prioritization: Critical and High first; check "Blocked Reason" before
  planning the next action.

## Operating rules

- No unencrypted secrets anywhere.
- No blocking synchronous writes on read paths.
- Do not remove projects from the tracker.

## Web stack sketches (unimplemented)

- Next.js resilience engine: retries with backoff, circuit breakers,
  bulkheads, graceful shutdown, chaos testing.
- Ktor/PostgreSQL backend ideas for community features were discussed in the
  Keystone context; they are not part of this repository.

## Open questions

- What is the first shippable artifact: the resilience engine, the tracker
  automation, or the platform shell?
- Which of Ez_saas vs Aegis is the product name and which is the platform?
