/**
 * PassCardPreview — Props
 *
 * The card template itself only renders logo / type label / holder name /
 * barcode — no icon or background image injected. The icon image preview
 * lives in MediaAssetUploader/Preview (128×128 panel in the editor
 * workspace).
 */

/** Apple Pass 標準尺寸比例 */
export const PASS_ASPECT_RATIO = {
  width: 375,
  height: 503,
  ratio: '375 / 503',
} as const;

import type { HTMLAttributes } from 'react';
import type { CardType } from '@/components/business/dashboard/CardBuilderEditor/CardBuilderEditor.types';
import type { BarcodeType } from '@saome/shared/schemas/cardBuilder';
import type { CardFieldKey } from '@saome/shared/constants/card-fields';
import type { StampGridRows } from '@/components/business/stampCard/StampGridPreview';

/** 卡片預覽 Props */
export interface PassCardPreviewProps extends HTMLAttributes<HTMLDivElement> {
  /** 卡片名稱 */
  name?: string;
  /** 卡片類型
   *
   * Drives three independent pieces of preview rendering:
   *   - `PassCardPreviewHeader` — 2-line balance preview when
   *     `cardType ∈ {stamp_card, reward_card, cashback_card}`,
   *     rounded-full pill otherwise.
   *   - `PassCardPreviewStrip` — stamp grid icon row when
   *     `cardType ∈ {stamp_card, multipass}`.
   *   - `PassCardPreviewBody` — `memberLevel` slot becomes "獎勵 / Reward"
   *     when cardType ∈ {stamp_card, reward_card, cashback_card}:
   *       * stamp_card    → label = stampLabel, value = `rewardName`
   *                        (Step 6 top-level `rewardName` input).
   *       * reward_card   → label = stampLabel, value = `firstRewardTierName`
   *                        (Step 6 `rewardTiers[0].name` — first row only).
   *       * cashback_card  → label = stampLabel, value = `firstCashbackTierName`
   *                        (Step 6 `cashbackTiers[0].name` — first row only).
   *     For `discount_card` the override uses a distinct label
   *     (`discountLabel` → "折扣等級" / "Discount Tier"), value = `firstDiscountTierName`.
   *     (2026-09-10 stamp card member-level → reward refactor; extended
   *     2026-09-10 to also cover reward_card; extended 2026-09-12 to
   *     also cover cashback_card; extended 2026-09-18 to also cover
   *     discount_card.)
   */
  cardType?: CardType | null;
  /** 發卡機構標誌（可選，URL 或 SVG） */
  issuerLogo?: string;
  /** 卡片背景圖（可選，R2 URL）— 套用到整張卡片，而非僅 strip */
  backgroundImage?: string;
  /** 卡片背景色（可選）— 當無背景圖時作為卡片本體背景色（預設白色） */
  backgroundColor?: string;
  /** 卡片文字色 */
  textColor?: string;
  /** 顯示的面（正面/背面） */
  side?: 'front' | 'back';
  /** 持有人名稱（背面顯示） */
  holderName?: string;
  /** Barcode 格式 */
  barcodeType?: BarcodeType;
  /** 緊湊模式（用於手機框架內，縮小字體和間距） */
  compact?: boolean;
  /**
   * 左欄位選取的 field key（null = 顯示 placeholder）
   * 對應 templateSettings.leftField（DB 層）。當 null/undefined 時，body 顯示 placeholder。
   * 對應 PassCreator secondaryFields[0]：label = fieldPreview.{key}.label, value = fieldPreview.{key}.value。
   */
  leftField?: CardFieldKey | null;
  /**
   * 右欄位選取的 field key（null = 顯示 placeholder）
   * 對應 templateSettings.rightField（DB 層）。當 null/undefined 時，body 顯示 placeholder。
   * 對應 PassCreator secondaryFields[1]：label = fieldPreview.{key}.label, value = fieldPreview.{key}.value。
   */
  rightField?: CardFieldKey | null;
  /**
   * 集點印章：行數（1..4）。對應 templateSettings.stampGridRows。
   * 與 cardType + stampIconId 共同決定 strip 是否 render StampGridPreview。
   * Stamp grid feature 2026-09-04。
   */
  stampGridRows?: StampGridRows;
  /**
   * 集點印章：icon manifest id（例如 'bell'）。對應 templateSettings.stampIconId。
   * 空字串或 undefined 時，strip 維持既有 CreditCard icon + name 渲染。
   * Stamp grid feature 2026-09-04。
   */
  stampIconId?: string;
  /**
   * Live reward name from the editor store (Step 6 `step6-reward-name`
   * input). Surfaced as the preview `value` for the `memberLevel` slot when
   * `cardType === 'stamp_card'` (PassCardPreviewBody applies the
   * stamp-card → reward override). Optional — when omitted or empty, the
   * preview renders an empty value.
   * (2026-09-10 stamp card member-level → reward refactor.)
   */
  rewardName?: string;
  /**
   * First reward tier name from the editor store (Step 6
   * `rewardTiers[0].name`). Surfaced as the preview `value` for the
   * `memberLevel` slot when `cardType === 'reward_card'`. Optional — when
   * omitted / empty / when the tier array is empty, the preview renders an
   * empty value (matches stamp_card empty-input UX). Differs from
   * `rewardName` only in the data source: reward_card uses a multi-tier
   * structure, so the value reads the FIRST tier's name instead of a
   * top-level string.
   * (2026-09-10 reward card member-level → reward refactor extension.)
   */
  firstRewardTierName?: string;
  /**
   * First cashback tier name from the editor store (Step 6
   * `cashbackTiers[0].name`). Surfaced as the preview `value` for the
   * `memberLevel` slot when `cardType === 'cashback_card'`. Optional — when
   * omitted / empty / when the tier array is empty, the preview renders an
   * empty value (matches stamp_card / reward_card empty-input UX). Differs
   * from `rewardName` / `firstRewardTierName` only in the data source:
   * cashback_card uses a multi-tier structure, so the value reads the
   * FIRST tier's name instead of a top-level string.
   * (2026-09-12 cashback card member-level → reward refactor.)
   */
  firstCashbackTierName?: string;
  /**
   * 2026-09-13 membership card (restored) — First membership tier name
   * from the editor store (Step 6 `membershipTiers[0].name`). Surfaced as
   * the preview `value` for the `memberLevel` slot when
   * `cardType === 'membership_card'`. Optional — when omitted / empty /
   * when `membershipTiers` is empty, the preview renders an empty value.
   *
   * Differs from stamp/reward/cashback:
   *   - Label uses `fieldPreview.memberLevel.label` (default "會員等級" /
   *     "Member Level") — NOT `stampLabel`. Membership cards keep their
   *     tier semantic identity on the label.
   *   - Value source is the FIRST membership tier's name (mirrors the
   *     reward_card / cashback_card pattern: read first row's name).
   */
  firstMembershipTierName?: string;
  /**
   * 2026-09-18 discount card — First discount tier name from the editor
   * store (Step 6 `discountTiers[0].name`). Surfaced as the preview
   * `value` for the `memberLevel` slot when `cardType === 'discount_card'`.
   * Optional — when omitted / empty / when `discountTiers` is empty, the
   * preview renders an empty value (matches stamp_card / reward_card /
   * cashback_card / membership_card empty-input UX).
   *
   * Differs from stamp/reward/cashback ONLY in the label: uses
   * `fieldPreview.memberLevel.discountLabel` ("折扣等級" / "Discount Tier")
   * rather than `stampLabel` ("獎勵" / "Reward"). Differs from membership_card
   * in the label (membership uses the default `fieldPreview.memberLevel.label`).
   * Value source mirrors the reward_card / cashback_card / membership_card
   * pattern: reads the FIRST row's name from the multi-tier array.
   */
  firstDiscountTierName?: string;
  /**
   * 2026-09-19 coupon card — Number of coupons to render for the
   * `couponRemainingCount` preview slot. Forwarded to the body's
   * resolveSlot which interpolates it into i18n
   * `couponRemainingCount.countFormat` ("5張" / "5 sheets"). When
   * omitted / undefined, body falls back to the i18n static demo value
   * "1張" / "1 sheet".
   *
   * 2026-09-20 type change: was `string` (the preview bridged
   * `String(couponIssueCount)` directly, which lost the i18n unit
   * suffix and rendered bare digits like "5"). Now `number | undefined`
   * so the body always composes the unit via i18n.
   *
   * Sourced from `couponIssueCount` (Step 6 發券張數 field). Default
   * 1 → body renders the static demo "1張" / "1 sheet". User-edited
   * value N → body renders "{{N}}張" / "{{N}} sheets".
   */
  firstCouponRemainingCount?: number;
  /**
   * 2026-09-19 coupon card — Discount type discriminator from the editor
   * store (`couponDiscountType` ∈ `'amount_off' | 'percent_off'`). When
   * `percent_off` and the user has set `couponDiscountPercent`, the
   * preview shows `<percent>%折扣` for the `couponDiscount` field;
   * otherwise it falls back to the currency-driven
   * `COUPON_PREVIEW_AMOUNTS[currency].couponDiscount` demo string.
   *
   * Optional — when omitted, the body reads directly from the store
   * (same derivation pattern as `cashbackTiers` / `discountTiers`).
   */
  couponDiscountType?: import('@saome/shared/constants/coupon-card').CouponDiscountType;
  /**
   * 2026-09-19 coupon card — Cash discount amount from the editor store.
   * Currently not rendered directly in the preview (the discount slot
   * uses currency-driven defaults for amount_off); reserved for future
   * per-template override.
   */
  couponDiscountAmount?: number | null;
  /**
   * 2026-09-19 coupon card — Percent discount (1-100) from the editor
   * store. Rendered as the value for `couponDiscount` when
   * `couponDiscountType === 'percent_off'`. Optional — when omitted /
   * null, falls back to the currency-driven demo (matches the
   * `discountTierBracket` "no value yet → default fallback" UX).
   */
  couponDiscountPercent?: number | null;
  /**
   * 2026-11-07 multipass card — the template's tier ladder from the
   * editor store (Step 6 `multipassTiers`).
   *
   * Forwarded to PassCardPreviewBody so the three multipass slots
   * (`multipassCompleted`, `multipassPointsToNextTier`,
   * `multipassRewardContent`) can be derived with the SAME shared
   * formatter the backend uses
   * (`@saome/shared/logic/multipassTier.ts`).
   *
   * This REPLACES the former `firstMultipassRewardType` /
   * `firstMultipassRewardValue` pair — the ladder carries both, plus
   * the `stampsNeeded` thresholds the "To Next Tier" slot needs.
   */
  multipassTiers?: ReadonlyArray<import('@saome/shared/logic/multipassTier').MultipassTierConfig>;
  /**
   * 2026-09-20 multipass card — First multipass tier name from the editor
   * store (Step 6 `multipassTiers[0].name`). Surfaced as the preview
   * `value` for the COMMON `memberLevel` slot when `cardType === 'multipass'`
   * (PassCardPreviewBody applies the multipass override branch — mirrors
   * the `membership_card` pattern). The label uses the default
   * `fieldPreview.memberLevel.label` ("會員等級" / "Member Level"), NOT
   * `stampLabel` — multipass is a tier-identity card.
   *
   * Optional — when omitted / undefined / when `multipassTiers` is empty,
   * the preview renders an empty value (matches stamp/reward/cashback/
   * membership empty-input UX).
   *
   * Note: the original 2026-09-20 implementation used a dedicated
   * `multipassMemberLevel` CardFieldKey + a `fieldPreview.multipassMemberLevel`
   * translation. After 2026-09-20 review, the dedicated key was found
   * redundant: the common `memberLevel` slot already exists in the
   * dropdown (its `hideOnCardTypes: ['coupon_card']` does NOT exclude
   * multipass), and mirroring the `membership_card` override pattern
   * keeps the label semantic consistent. Removed the dedicated key.
   */
  firstMultipassTierName?: string;
  /**
   * 2026-09-13 membership card — 會員獎勵 sub-rows from the first
   * membership tier (`membershipTiers[0].rewards`). Surfaced as a new
   * Section 1.5 in PassCardPreviewBack when `isMembership` is true.
   */
  membershipTiersRewards?: ReadonlyArray<{ label: string; value: string }>;
  /**
   * 2026-09-13 membership card — boolean flag forwarded from
   * CardBuilderEditorPreview. When true, PassCardPreviewStrip switches
   * from "icon + name" default layout to "User icon + 會員姓名
   * label/value" pair layout. PassCardPreviewBack uses it to gate the
   * "會員獎勵" Section 1.5.
   */
  isMembership?: boolean;
  /**
   * 卡片描述（背面 Section 1）。對應 templateSettings.description。
   * Step 4 card-info 2026-09-04。空字串或 undefined 時，預覽顯示 placeholder。
   */
  description?: string;
  /**
   * 背面欄位（背面 Section 4）。對應 templateSettings.backFields。
   * Step 4 card-info 2026-09-04。空陣列或 undefined 時，預覽顯示 placeholder。
   */
  backFields?: ReadonlyArray<{ label: string; value: string }>;
  /**
   * 專屬連結（背面 Section 5）。對應 templateSettings.links。
   * Step 4 card-info 2026-09-04。空陣列或 undefined 時，預覽顯示 empty hint。
   */
  links?: ReadonlyArray<{ label: string; value: string }>;
}
