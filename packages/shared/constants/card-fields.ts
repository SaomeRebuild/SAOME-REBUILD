/**
 * Card display fields — single source of truth for selectable card face fields.
 *
 * @module shared/constants/card-fields
 * @description Fields that can be displayed on a card face (left/right slots).
 * Shared by:
 *   - Frontend Step 3 "顯示欄位" selector:
 *     apps/frontend/src/components/business/dashboard/CardBuilderEditor/Step3CardFields/
 *   - Shared templateSettingsSchema: packages/shared/schemas/card/
 *   - Backend mirror: apps/backend/src/modules/cards/schemas/request.ts
 *
 * Plan: step3_card_fields_selector_baffa936.plan.md
 *
 * Step 1 card type may add/remove options in future plans; this file ships
 * only the six common fields used by every card type. The `as const` array
 * is the single source of truth — both the zod enum (in card.ts) and the
 * CARD_FIELDS array (here) must be kept in sync.
 */

/**
 * Field group — controls where the option is shown in the editor UI.
 *
 *   - 'common' : every card type sees this option in the Step 3 left/right
 *                field selector (phone, email, member level, etc).
 *   - 'stamp'  : only cardType === 'stamp_card' sees this option.
 *                Stamp-specific data (point balance, stamp progress, etc.)
 *                is meaningless on non-stamp cards, so these options are
 *                hidden rather than rendered as a confusing placeholder.
 *                (Decoupled from multipass on 2026-09-20 — multipass now
 *                has its own 'multipass' group.)
 *   - 'multipass': only cardType === 'multipass' sees this option.
 *                Multipass-specific fields will be defined by the user.
 *   - 'reward' : only cardType === 'reward_card' sees this option.
 *                Reward-specific data (points to next tier, current point
 *                balance) is meaningless on non-reward cards.
 *
 * The `group` discriminator is the single source of truth for the
 * conditional filter: `Step3CardFields` reads `group` and filters
 * declaratively, so adding a new field requires editing only this file.
 *
 * For fields that should be SHOWN everywhere EXCEPT specific card types,
 * use `CardFieldDefinition.hideOnCardTypes` (declared below) rather than
 * adding a new group. Example: `memberName` is hidden for `membership_card`
 * because the pass record name is already surfaced via the SQL column
 * `templates.name`, so duplicating it as a left/right face field is
 * redundant. See plan `membership_card_conditional_ui_hide` (2026-09-13).
 */
export type CardFieldGroup = 'common' | 'stamp' | 'multipass' | 'reward' | 'cashback' | 'discount' | 'coupon';

/**
 * Canonical field keys. Order is user-visible in the dropdown for common
 * keys; stamp-group keys are appended after the common keys (and only shown
 * when cardType === 'stamp_card'); multipass-group keys are appended after
 * stamp keys (only shown when cardType === 'multipass'); reward-group keys
 * are appended last (only shown when cardType === 'reward_card').
 *
 * IMPORTANT: Adding a new key requires syncing:
 *   1. cardFieldKeySchema in packages/shared/schemas/card/ (auto-derived
 *      from this array via `z.enum([...CARD_FIELD_KEYS])`)
 *   2. TemplateSettings.leftField/rightField interface (apps/backend/.../db/templates.ts)
 *   3. i18n step3.fieldsSection.fields.{key} in cardEditor.{zh-TW,en}.ts
 *   4. CARD_FIELDS entry below (with the right `group` discriminator)
 *   5. i18n fieldPreview.{key} in passCard.{zh-TW,en}.ts (label + value)
 */
export const CARD_FIELD_KEYS = [
  'phone',
  'email',
  'memberLevel',
  'birthday',
  'visitCount',
  'memberName',
  'availableRewards',
  'totalStamps',
  'stampsRemaining',
  // ── reward: only reward_card ──────────────────────────────────────────
  // 2026-09-10 reward_card Step 3 display-field extension:
  //   pointsToNextTier — 到下一階還差 / Points to Next Tier
  //   currentPoints    — 已累積點數 / Current Points
  // The label / value for the preview-only demo are static strings defined
  // in passCard.{zh-TW,en}.ts (matching the existing phone/email pattern).
  // Real values will be sourced from the member row once PassCreator is
  // wired (same as other demo fields).
  'pointsToNextTier',
  'currentPoints',
  // ── cashback: only cashback_card ─────────────────────────────────────
  // 2026-09-12 cashback card Step 3 display-field extension:
  //   pointsToNextTierCashback — 到下個層級還差 / Amount to Next Tier
  //   accumulatedSpendCashback — 已累積消費 / Accumulated Spending
  // Cashback fields are semantically distinct from reward_card fields
  // (spend amounts vs. points), so they use separate keys rather than
  // overloading the existing points keys. The English label deliberately
  // drops "Points" because cashback is spend-based, not point-based.
  // (2026-09-12 copy fix: "Points to Next Tier" → "Amount to Next Tier".)
  'pointsToNextTierCashback',
  'accumulatedSpendCashback',
  // ── discount: only discount_card ───────────────────────────────────────
  // 2026-09-18 discount card Step 3 display-field extension:
  //   pointsToNextTierDiscount  — 到下一級還差 / Amount to Next Tier
  //   discountTierBracket       — 折扣級距 / Discount Tier Bracket
  //   accumulatedSpendDiscount  — 累積消費 / Accumulated Spending
  // Discount fields mirror the cashback shape but use distinct keys:
  //   - The tier value source differs (discountTiers[0].discountPercent
  //     for the bracket vs cashbackTiers[0].cashbackPercent for the
  //     cashback equivalent).
  //   - The semantic intent differs (discount = price reduction vs
  //     cashback = post-purchase refund).
  // The English label for `pointsToNextTierDiscount` mirrors the cashback
  // "Amount to Next Tier" copy (same spend-based currency contract, no
  // "Points" suffix).
  'pointsToNextTierDiscount',
  'discountTierBracket',
  'accumulatedSpendDiscount',
  // ── coupon: only coupon_card ───────────────────────────────────────────
  // 2026-09-19 coupon card Step 3 display-field extension:
  //   couponRemainingCount — 剩餘張數 / Remaining Count
  //   couponDiscount       — 折扣優惠 / Discount Offer
  // Coupon fields are static / currency-driven demo values (matching the
  // existing phone/email/totalStamps pattern) — no live store-derived
  // counter yet (no redemption/issuance flow exists). Discount slot uses
  // `COUPON_PREVIEW_AMOUNTS[currency]` for the amount_off demo and a
  // store-driven `couponDiscountPercent` for percent_off. Both keys are
  // i18n-driven for label, with value sourced at runtime.
  'couponRemainingCount',
  'couponDiscount',
  // ── multipass: only multipass (2026-09-20) ────────────────────────
  // MultiPass card Step 3 display-field extension:
  //   multipassCompleted        — 累積已滿 / Cumulative Completed
  //   multipassPointsToNextTier — 到下個等級還差 / Points to Next Tier
  //   multipassRewardContent    — 獎勵內容 / Reward Content
  //
  // 2026-11-07 — all three now carry a REAL runtime value, formatted
  // by `packages/shared/logic/multipassTier.ts` (shared with the
  // editor preview, so the preview and the issued pass cannot drift).
  // They are no longer the "static demo pattern" they used to be
  // (the preview used to show hard-coded `1次` / `2次集滿`).
  //
  // The multipass "Member Level" slot intentionally reuses the existing
  // common `memberLevel` key (its `hideOnCardTypes: ['coupon_card']` does
  // not exclude multipass) — PassCardPreviewBody handles the override via
  // its `multipass + memberLevel` branch, mirroring the `membership_card`
  // pattern (label = default `fieldPreview.memberLevel.label`, value =
  // `firstMultipassTierName ?? ''`). No dedicated `multipassMemberLevel`
  // key is needed; the dropdown option surfaces the same "會員等級" /
  // "Member Level" entry for both `memberLevel` (any common usage) and
  // multipass's first-tier-name value source.
  'multipassCompleted',
  'multipassPointsToNextTier',
  'multipassRewardContent',
] as const;

/**
 * Type-only import for `hideOnCardTypes` typing. Kept as a type-only
 * import (via `import type`) so this constants module stays runtime-free
 * and circular-free — `card.ts` does not depend on anything in this file
 * for runtime, but this file needs the `CardType` union for the new
 * `hideOnCardTypes` field on `CardFieldDefinition` (2026-09-13).
 */
import type { CardType } from '../schemas/card';
import type { HeaderSlotPasscreatorKey } from './headerSlots';

export type CardFieldKey = (typeof CARD_FIELD_KEYS)[number];

/**
 * v12 (2026-10-12): Passcreator V2 `fields[].type` enum for face
 * display fields. Subset of `PasscreatorFieldType` (defined in
 * `apps/backend/src/shared/lib/passcreator.ts`) — the wider enum also
 * includes 'currency' / 'barcode' but those are reserved for pass-wide
 * metadata, not face slots, so they don't appear here.
 *
 * Single source of truth: each CARD_FIELDS entry declares its
 * `semanticType` once; backend `mapFieldType()` reads from this map
 * (no hard-coded switch). Adding a new key without a `semanticType`
 * is a TypeScript error — that's the machine-checked drift guard.
 *
 * v12 history: replaces the 19-case hard-coded switch that previously
 * lived in `apps/backend/src/modules/pass-templates/services/passTemplateMapping.ts::mapFieldType`.
 * See `runs/improvements/feedback/20261012-step8-passcreator-v11-cross-reference-fields.md` § 教訓 4.
 */
export type FieldSemanticType = 'text' | 'number' | 'date';

export interface CardFieldDefinition {
  key: CardFieldKey;
  /** i18n key path inside the 'cardEditor' namespace */
  labelKey: string;
  /**
   * Which card types see this option in the Step 3 selector.
   * - 'common'    : always shown
   * - 'stamp'     : only shown when cardType === 'stamp_card'
   * - 'multipass' : only shown when cardType === 'multipass'
   * - 'reward'    : only shown when cardType === 'reward_card'
   * - 'cashback'  : only shown when cardType === 'cashback_card'
   * - 'discount'  : only shown when cardType === 'discount_card'
   */
  group: CardFieldGroup;
  /**
   * Card types for which this option is HIDDEN in the Step 3 selector.
   *
   * Inverse of `group`: 'common' fields are normally shown for every card
   * type, but a field like `memberName` should NOT appear when
   * `cardType === 'membership_card'` (the pass record name is already
   * surfaced via the SQL `templates.name` column, so duplicating it on
   * the card face is redundant — plan `membership_card_conditional_ui_hide`).
   *
   * Defaults to `undefined` (= no exclusion). Consumers:
   *   - `filterCARD_FIELDS_BY_CARD_TYPE` drops entries whose
   *     `hideOnCardTypes` contains the current cardType.
   *   - The store keeps the user's stored `leftField` / `rightField` value
   *     intact (the filter only affects dropdown options, not the
   *     stored value) — matches the existing stamp_group "no silent data
   *     loss" convention.
   *
   * Optional + readonly tuple. Adding more card-type-specific exclusions
   * in the future requires editing only this file.
   */
  hideOnCardTypes?: readonly CardType[];
  /**
   * v12 (2026-10-12): Passcreator V2 `fields[].type` enum for the
   * `primaryFields[].type` / `secondaryFields[].type` slot. Set ONCE
   * here and read by `mapFieldType()` via CARD_FIELDS metadata.
   *
   * Required (no default). TypeScript catches missing values at build
   * time. The 'date' value drives Passcreator's date-rendering widget
   * (calendar picker on per-pass issuance); 'number' drives numeric
   * formatting (commas / decimal places); 'text' is the safe fallback
   * for free-form strings.
   */
  semanticType: FieldSemanticType;
}

/**
 * UI-order iteration source. Keep this aligned with CARD_FIELD_KEYS.
 *
 * The `labelKey` is intentionally a relative path inside the 'cardEditor'
 * namespace — consumers must call `t(field.labelKey)` with the namespace
 * pre-bound via `useTranslation('cardEditor')`. Using a relative path keeps
 * the namespace boundary explicit at the call site (no `cardEditor.` prefix
 * baked into the constant, which would cause double-prefix drift under
 * rule 023 § Namespace Naming).
 *
 * `memberName` carries `hideOnCardTypes: ['membership_card']` (2026-09-13).
 * The pass record name is already shown via `templates.name` (the
 * `CardBuilderEditorHeader` logo text is also sourced from
 * `templates.settings.logoText` — see the 2026-09-13 semantic swap),
 * so re-surfacing "會員姓名" as a Step 3 face field on a membership
 * card is redundant. The store value is preserved when switching card
 * type — only the dropdown option is filtered out.
 */
export const CARD_FIELDS: readonly CardFieldDefinition[] = [
  // ── common: every card type ────────────────────────────────────────────
  { key: 'phone',       group: 'common', labelKey: 'step3.fieldsSection.fields.phone',       semanticType: 'text' },
  { key: 'email',       group: 'common', labelKey: 'step3.fieldsSection.fields.email',       semanticType: 'text' },
  { key: 'memberLevel', group: 'common', labelKey: 'step3.fieldsSection.fields.memberLevel', semanticType: 'text', hideOnCardTypes: ['coupon_card', 'gift_card'] },
  { key: 'birthday',    group: 'common', labelKey: 'step3.fieldsSection.fields.birthday',    semanticType: 'date' },
  // 2026-10-27 — `visitCount` was `number` until this change. Its
  // runtime value is a "number + unit" pack (`5 次` / `5 times`), not
  // a bare integer, and a `number` slot makes Passcreator reject the
  // string with a 400 that takes the WHOLE payload down.
  //
  // WHY: the unit follows the TEMPLATE's language (see
  // `packages/shared/logic/visitCount.ts`), and a bare number cannot
  // carry a unit. This is the same failure the discount slots hit on
  // the same day — see the discount block below for the full
  // rationale and the 400-fallback mitigation.
  { key: 'visitCount',  group: 'common', labelKey: 'step3.fieldsSection.fields.visitCount',  semanticType: 'text' },
  {
    key: 'memberName',
    group: 'common',
    labelKey: 'step3.fieldsSection.fields.memberName',
    hideOnCardTypes: ['membership_card'],
    semanticType: 'text',
  },
  // ── stamp: only stamp_card (decoupled from multipass 2026-09-20) ────────────
  { key: 'availableRewards', group: 'stamp', labelKey: 'step3.fieldsSection.fields.availableRewards', semanticType: 'number' },
  { key: 'totalStamps',      group: 'stamp', labelKey: 'step3.fieldsSection.fields.totalStamps',      semanticType: 'number' },
  { key: 'stampsRemaining',  group: 'stamp', labelKey: 'step3.fieldsSection.fields.stampsRemaining',  semanticType: 'number' },
  // ── reward: only reward_card (2026-09-10) ──────────────────────────────
  // Display-field extension for the Reward Card tier system. Preview values
  // are static demo strings (see passCard.{zh-TW,en}.ts fieldPreview);
  // real values will be sourced from the member row once PassCreator is
  // wired (same deferred path as phone / email / visitCount).
  { key: 'pointsToNextTier', group: 'reward', labelKey: 'step3.fieldsSection.fields.pointsToNextTier', semanticType: 'number' },
  { key: 'currentPoints',    group: 'reward', labelKey: 'step3.fieldsSection.fields.currentPoints',    semanticType: 'number' },
  // ── cashback: only cashback_card (2026-09-12) ───────────────────────
  // Display-field extension for the Cashback Card tier system. Preview values
  // are static demo strings (see passCard.{zh-TW,en}.ts fieldPreview);
  // real values will be sourced from the member row once PassCreator is
  // wired (same deferred path as phone / email / visitCount).
  { key: 'pointsToNextTierCashback',   group: 'cashback', labelKey: 'step3.fieldsSection.fields.pointsToNextTierCashback',   semanticType: 'number' },
  { key: 'accumulatedSpendCashback',   group: 'cashback', labelKey: 'step3.fieldsSection.fields.accumulatedSpendCashback',   semanticType: 'number' },
  // ── discount: only discount_card (2026-09-18) ────────────────────────
  // Display-field extension for the Discount Card tier system. Preview values
  // for the two amount fields are static demo strings sourced from the
  // currency-driven `DISCOUNT_PREVIEW_AMOUNTS` constant (same pattern as
  // cashback); the `discountTierBracket` field renders the live
  // `discountTiers[0].discountPercent` directly from the store.
  //
  // 2026-10-27 — all three are `semanticType: 'text'`, NOT 'number'.
  //
  // WHY: their runtime values are DISPLAY STRINGS, not bare numbers.
  // The Wallet shows a "number + unit" pack (`10元` / `NT$ 10` / `R10`
  // / `2%`) because the unit placement follows the template's language
  // and a bare number cannot carry a unit. Passcreator validates a
  // per-pass value against the field type its TEMPLATE declared, so a
  // `number` slot rejects `"10元"` and takes the whole PATCH down with
  // it — every other field in the same payload stops syncing too.
  //
  // This is the same failure the `∞` expiry sentinel hit on 2026-10-26
  // (a `date` slot rejecting a non-date string); see
  // `runs/decisions/2026-10-26-pass-unlimited-expiry-slot.md`.
  //
  // CONSEQUENCE: a template pushed BEFORE this change still declares
  // these slots as `number`, and the runtime's string values are
  // rejected by it until the tenant re-pushes Step 8. Until then the
  // 400 fallback in `v3-pass.ts` drops the offending keys and syncs
  // the rest (flagged `degraded`).
  { key: 'pointsToNextTierDiscount',   group: 'discount', labelKey: 'step3.fieldsSection.fields.pointsToNextTierDiscount',   semanticType: 'text' },
  { key: 'discountTierBracket',        group: 'discount', labelKey: 'step3.fieldsSection.fields.discountTierBracket',        semanticType: 'text' },
  { key: 'accumulatedSpendDiscount',   group: 'discount', labelKey: 'step3.fieldsSection.fields.accumulatedSpendDiscount',   semanticType: 'text' },
  // ── coupon: only coupon_card (2026-09-19) ────────────────────────────────
  // Display-field extension for the Coupon Card editor.
  //   - couponRemainingCount: 剩餘張數 / Remaining Count — static demo
  //     value ("1張" / "1 sheet") sourced from passCard.*.ts fieldPreview.
  //     No live counter yet (no redemption/issuance flow exists); the
  //     static value matches the existing phone/email/totalStamps pattern.
  //   - couponDiscount: 折扣優惠 / Discount Offer — currency-driven value
  //     (`COUPON_PREVIEW_AMOUNTS[currency]`) for amount_off, and
  //     store-driven `${couponDiscountPercent}%折扣` for percent_off.
  { key: 'couponRemainingCount',       group: 'coupon', labelKey: 'step3.fieldsSection.fields.couponRemainingCount',       semanticType: 'number' },
  { key: 'couponDiscount',             group: 'coupon', labelKey: 'step3.fieldsSection.fields.couponDiscount',             semanticType: 'number' },
  // ── multipass: only multipass (2026-09-20; retyped 2026-11-07) ──────────
  // Display-field extension for the MultiPass Card editor.
  //
  // 2026-11-07 — all three are `semanticType: 'text'`, NOT 'number'.
  //
  // WHY: their runtime values are DISPLAY STRINGS, not bare numbers.
  // The Wallet shows a "number + unit" pack (`0次` / `0x` /
  // `5次集滿` / `5x to complete` / `10元折扣` / `NT$10 off`) because the
  // unit placement follows the template's language, and a bare number
  // cannot carry a unit. Passcreator validates a per-pass value
  // against the field type its TEMPLATE declared, so a `number` slot
  // rejects `"0次"` and takes the whole payload down with it — every
  // other field in the same request stops syncing too.
  //
  // This is the SAME failure the discount slots and `visitCount` hit
  // on 2026-10-27, and the same fix — see the discount block above
  // for the full rationale.
  //
  // CONSEQUENCE: a template pushed BEFORE this change still declares
  // these slots as `number`, and the runtime's string values are
  // rejected by it until the tenant re-pushes Step 8. Until then the
  // 400 fallback in `v3-pass.ts` drops the offending keys and syncs
  // the rest (flagged `degraded`) — see `TYPE_DOWNGRADED_TEXT_FIELDS`.
  //
  //   - multipassCompleted: 累積已滿 / Cumulative Completed — the
  //     holder's completed-tier count, formatted by
  //     `packages/shared/logic/multipassTier.ts`.
  //   - multipassPointsToNextTier: 到下個等級還差 / Points to Next Tier
  //     — the stamp gap to the next tier.
  //   - multipassRewardContent: 獎勵內容 / Reward Content — the FIRST
  //     tier's reward, formatted by the same module.
  { key: 'multipassCompleted',         group: 'multipass', labelKey: 'step3.fieldsSection.fields.multipassCompleted',         semanticType: 'text' },
  { key: 'multipassPointsToNextTier',  group: 'multipass', labelKey: 'step3.fieldsSection.fields.multipassPointsToNextTier',  semanticType: 'text' },
  { key: 'multipassRewardContent',     group: 'multipass', labelKey: 'step3.fieldsSection.fields.multipassRewardContent',     semanticType: 'text' },
  // The multipass "Member Level" slot is NOT a dedicated entry here — it
  // reuses the common `memberLevel` field, whose `hideOnCardTypes:
  // ['coupon_card']` does NOT exclude multipass. PassCardPreviewBody handles
  // the override via its `multipass + memberLevel` branch (mirrors
  // `membership_card` pattern: label = default memberLevel label, value =
  // `firstMultipassTierName ?? ''`).
];

/**
 * The face fields whose upstream Passcreator field type was CHANGED
 * to `text` on 2026-10-27 (plus the multipass family, 2026-11-07).
 *
 * WHY THIS SET EXISTS
 *
 * These slots were declared `semanticType: 'number'` until
 * 2026-10-27, which made the template push them with
 * `type: 'number'`. Their runtime values are display strings
 * (`10元` / `NT$ 10` / `R10` / `2%` / `5 次` / `5 times`), because
 * the unit placement follows the template's language.
 *
 * Passcreator validates a per-pass value against the field type its
 * TEMPLATE declared, so a template pushed BEFORE the change rejects
 * those strings with a 400 — and the rejection takes the WHOLE
 * payload down: every other field in the same request stops syncing
 * too.
 *
 * The runtime uses this set to decide which keys are safe to drop and
 * retry without (see
 * `apps/backend/src/shared/lib/passcreator/v3-pass.ts`). Until the
 * tenant re-pushes Step 8, the drop-and-retry path keeps the other
 * fields flowing.
 *
 * `memberLevel` is NOT in this set: it was already `text`, so a
 * template declaring it as `number` never existed.
 *
 * 2026-10-27 — renamed from `DISCOUNT_TYPE_DOWNGRADED_FIELDS`. The old
 * name said "discount", but `visitCount` is a COMMON field (every card
 * type can bind it), so the name became actively misleading. The
 * current name describes WHAT the set is: the fields whose value is a
 * text payload that a legacy `number` template would reject.
 *
 * 2026-11-07 — the three MULTIPASS slots joined the set:
 * `multipassCompleted` (`0次` / `0x`), `multipassPointsToNextTier`
 * (`2次集滿` / `2x to complete`) and `multipassRewardContent`
 * (`10元折扣` / `NT$10 off`). Their runtime values are display strings
 * produced by `packages/shared/logic/multipassTier.ts` — the same
 * "number + unit" contract the discount slots and the visit counter
 * follow. A legacy template declaring them as `number` would reject
 * the string and take the whole payload down with it.
 *
 * Their `semanticType` was changed from `number` to `text` in the
 * same commit, so newly pushed templates declare the right type.
 * This set covers the templates pushed BEFORE that change.
 *
 * 2026-11-08 — the header `balance` slot joined the set. Its runtime
 * value is now a currency amount WITH its unit (`0元` / `NT$ 0` /
 * `R0`), formatted by `formatTierAmount` — the same "number + unit"
 * contract the discount and multipass slots follow. A legacy template
 * declaring `balance` as `number` would reject the string and take
 * the whole payload down with it.
 *
 * The set spans TWO namespaces: card face fields (`CardFieldKey`) and
 * header slots (`HeaderSlotPasscreatorKey`). The runtime payload
 * carries both in one flat object — the header slot's value lands
 * under its own Passcreator key — so the drop check must recognise
 * both kinds of key.
 *
 * @see runs/decisions/2026-10-27-pass-holder-spend-and-discount-tier.md
 * @see runs/decisions/2026-10-27-visit-count-unit-display.md
 */
export const TYPE_DOWNGRADED_TEXT_FIELDS: ReadonlySet<
  CardFieldKey | HeaderSlotPasscreatorKey
> =
  new Set([
    'pointsToNextTierDiscount',
    'discountTierBracket',
    'accumulatedSpendDiscount',
    'visitCount',
    'multipassCompleted',
    'multipassPointsToNextTier',
    'multipassRewardContent',
    'balance',
  ]);
