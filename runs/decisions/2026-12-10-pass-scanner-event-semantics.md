# Decision: Pass Scanner event semantics (Q1-Q6)

## Background

The standalone Scanner module is a staff-facing checkout path: scan a
wallet pass (QR / PDF417), look the holder up by serial, then record
checkout / visit / stamp / redemption facts. The runtime value model
already has an append-only ledger (`pass_events`) folded by
`reducePassValues` in `packages/shared/logic/passValueCalculator.ts`.
This decision fixes how scanner operations map onto that ledger before
any schema is written, so web, backend, and a future React Native
client share one semantics.

## Options and decision

### Q1 - Operation mapping onto the ledger

- Option A: widen `pass_events.event_type` CHECK with new variants
  (`visit`, `stamp`, `coupon_redeem`, ...). Rejected: needs a migration,
  a reducer change, and archive-view changes for an operation that is
  still one signed metric change.
- **Decision: Option B** - every scanner operation is one or more
  `metric_delta` events (the existing union member) plus an operation
  `reason` recorded only in the scanner operation response. No
  migration, no reducer change. `scannerActions.ts` (shared, pure) is
  the single place that turns `(cardType, templateSettings, input,
  snapshot, lastVisitAt, now)` into the delta list; the backend
  recomputes it and never trusts client-computed deltas.

### Q2 - Visit de-duplication window

- **Decision (2026-12-10, confirmed):** rolling 24h per pass holder.
  Pure visit, visit+spend, and spend-only all count as the same single
  visit. Within 24h of the last counted visit, the visit delta is
  skipped while spend / points / stamps still apply. Decided by the
  backend inside the operation service from the ledger's last
  `visitCount +1` event; the client only previews. Boundary is
  exclusive: exactly 24h00m counts again; 23h59m does not.

### Q3 - Idempotency key rule

- **Decision:** the client generates one UUID per operation intent
  (`crypto.randomUUID()` on web; injected platform port on RN). A
  multi-delta operation derives sub-keys `${key}#0..#n` (one per
  `metric_delta`, in list order). The DB unique constraint is scoped
  per holder, so a network retry with the same key replays as
  `duplicate` instead of double-applying. Keys are required on every
  operation request; the schema enforces UUID shape.

### Q4 - Refund / reversal semantics

- Option A: dedicated compensating event type. Rejected for the same
  reason as Q1.
- **Decision:** a `refund` operation writes negative deltas -
  `spendAccumulated -amount` and, when the staff supplies them,
  `pointsBalance -pointsToReverse` / `cashbackBalance
  -cashbackToReverse` for the earning that refund voids. The reducer
  rejects any result below zero, so an over-refund rolls back instead
  of clamping. `reason` is required and the original transaction is
  referenced only in staff-entered text (no ledger foreign key in v1).

### Q5 - Earn rate source

- **Decision (2026-12-10, confirmed):** the issuing tenant's template
  decides. Staff enter only the checkout amount; the preview shows the
  points / cashback the template rule grants, and the backend
  recomputes before writing.
  - `reward_card`: `earningMode=based_on_spending` ->
    `floor(amount / tier.pointsPerSpendAmount) * tier.pointsPerSpendPoints`,
    tier resolved from current `pointsBalance` against `rewardTiers`
    thresholds. `based_on_visits` -> `tier.pointsPerVisit`. No mode or
    no rate configured: checkout records spend only and the UI states
    that no automatic earn rule exists (never guess a default).
  - `cashback_card`: tier resolved from `spendAccumulated + amount`
    (`cashbackTiers`); `cashbackBalance += amount * percent / 100`.
  - `discount_card`: tier resolved likewise (`discountTiers`); the
    discount percentage is previewed, `spendAccumulated` records the
    gross amount (the tier ladder is a pricing-preview concern, not a
    balance).
  - `membership_card`: no fixed rule - staff enter the store's own
    discount percent; `spendAccumulated += amount * (1 - percent/100)`.
    The percent travels in the operation request for audit display.
  - `gift_card`: checkout spends prepaid points (`giftPoints -pointsToSpend`,
    staff-entered, bounded by balance via the reducer).
  - Manual points adjustment is an explicit exception (`manual_adjust`,
    required reason), never a substitute for the template rule.

### Q6 - Atomic boundary

- **Decision:** each `metric_delta` is its own `applyPassEvent`
  transaction (append + fold + snapshot, Passcreator PATCH after
  commit - the existing boundary). A multi-delta operation applies its
  deltas in order with the Q3 sub-keys; a failure mid-list surfaces the
  error and a retry with the same operation key resumes the remaining
  deltas as duplicates for the applied ones. The visit check is
  re-read from the ledger immediately before the visit delta is
  computed, under the same holder ordering the ledger fold enforces.

## RN migration mapping (Rule 024)

| Layer | Shared (no change) | Platform-specific (per app) |
|---|---|---|
| Contracts | `packages/shared/schemas/scanner.ts` | - |
| Earn / discount / visit rules | `packages/shared/logic/scannerActions.ts` (pure, no DOM/fetch) | - |
| Camera decode | - | `.web.ts` (BarcodeDetector / zxing-wasm) / `.native.ts` (Vision Camera / ML Kit stub throws) |
| Idempotency key | key format + sub-key derivation | `crypto.randomUUID()` (web) / injected generator (RN) |
| HTTP + auth | endpoint paths + payload shapes | fetch client, token storage (MMKV on RN) |
| Navigation entries | route name `scanner` | Tab bar / drawer item (FAB intent = central tab action) |

## Impact

- No migration: `pass_events` CHECK and `passEventSchema` union are
  unchanged (contract tests pin this).
- Backend: new `modules/scanner` (lookup + operation, tenant-scoped by
  JWT `tenantId`, serial matched against `pass_holders.barcode_value`,
  falling back to `pass_identifier`).
- Frontend: `ScannerWorkspace` L2 component; earn/visit previews call
  the same shared pure function the backend recomputes.
- Follow-up (not v1): `coupon_card` has no redeemed-count metric, so
  coupon redemption is not an operation until a metric exists; the UI
  does not offer it.
