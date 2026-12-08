# Stamp capacity refresh concurrency

## Background

Stamp card template capacity changes enqueue bounded refresh work for existing pass holders. The work runs from the scheduled handler and can overlap with later template saves or other refresh workers.

## Root cause

Selecting the first pending templates without changing their scheduling position allowed repeatedly failing templates to occupy every sweep slot. A generation check before the upstream push also left a race: a newer generation could complete while an older push was in flight, allowing the old push to finish after the newer job was cleared.

## Fix

Pending selection now locks a bounded set and advances `updated_at`, so failed jobs rotate behind untouched work. Refreshes use generation and cursor compare-and-set checkpoints. If a push is unverified, throws, or loses its checkpoint race, an atomic repair marker is written only when the persisted job has changed, preserving the newer capacity settings while ensuring another refresh remains pending.

## Learning

For retryable external writes, a database CAS after the request is not sufficient by itself. The failure path must preserve durable repair work even when the external request may have applied remotely. Scheduling fairness must also be explicit; retaining an error marker alone can starve healthy jobs.

## Verification

- Shared: 937 tests passed; coverage 82.52% lines.
- Backend: 902 tests passed, 23 skipped; typecheck passed.
- Capacity refresh and scheduled focused tests: 37 passed.
- Frontend: 2,081 tests passed; typecheck and lint passed.
- Browser smoke: 3 auth render/navigation tests passed.
- Context budget, one-off artifact gate, runtime lint, and diff whitespace checks passed.
