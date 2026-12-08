/**
 * Templates table queries.
 *
 * @module modules/cards/db/templates
 * @description Pure SQL functions for the `templates` table.
 */

import type { Sql } from '@/shared/db/client';
import type { CardFieldKey } from '@saome/shared/constants/card-fields';
import { STAMP_CAPACITY_REFRESH_KEY, stampCapacityRefreshJobSchema } from './stampCapacityRefresh';
export type { CardFieldKey };

export interface TemplatesRow {
  id: string;
  tenant_id: string;
  status: 'draft' | 'published' | 'abandoned';
  name: string;
  /** Card type. NULL = user has not selected a type yet (orphan draft). */
  card_type?: CardType;
  settings: TemplateSettings;
  created_at: Date;
  updated_at: Date;
  /** Draft TTL: now() + 24h. NULL = published/never-expires. */
  expires_at?: Date;
  /**
   * Upstream Passcreator template UUID. Set on first publish (Step 8
   * "Save & Publish"), updated on subsequent setting changes.
   *
   * NULL = card has not been pushed to Passcreator (draft or local-only).
   * Rule 019 § 4.1 layer 3 of 4: this column is the DB-layer mirror of
   * the shared schema's `passcreatorTemplateId` (layer 1) and the
   * backend request schema (layer 2). Optional in the TS interface
   * because the column itself is nullable; consumer code should treat
   * `undefined` and `null` equivalently.
   *
   * Migration: 20261011000001_021_add_passcreator_template_id.sql.
   */
  passcreator_template_id?: string | null;
}

/** Card types supported by the card builder */
export type CardType =
  | 'stamp_card'
  | 'cashback_card'
  | 'reward_card'
  | 'membership_card'
  | 'discount_card'
  | 'coupon_card'
  | 'multipass'
  | 'gift_card';

/**
 * Card face field keys (Step 3 — display fields).
 *
 * Mirrors `cardFieldKeySchema` in packages/shared/schemas/card/ and
 * `CARD_FIELD_KEYS` in packages/shared/constants/card-fields.ts. This is
 * the DB-layer interface (Rule 019 § 4.1, layer 3 of 4) so service param
 * types and JSONB column contracts pick up the same value set.
 *
 * 2026-09-10: this used to be a hand-maintained union literal (only the
 * 6 common keys were listed). That was a drift risk — every time
 * `CARD_FIELD_KEYS` was extended (stamp 3 keys, reward 2 keys), the
 * hand-maintained union silently diverged. Now sourced from
 * `@saome/shared/constants/card-fields::CardFieldKey` so the type
 * auto-conforms. Re-exported via `export type { CardFieldKey }` near the
 * top of this file to keep the public surface unchanged.
 */

export interface TemplateSettings {
  cardType?: CardType;
  barcodeType?: 'qr_code' | 'pdf_417';

  logoText?: string;
  issuerName?: string;
  passValidDays?: number | null;
  expiryDate?: string;
  currency?: 'TWD' | 'ZAR';

  language?: 'zh-TW' | 'en';
  issuerLogo?: string;

  iconImage?: string;

  backgroundImage?: string;
  backgroundColor?: string;
  textColor?: string;
  holderName?: string;
  cardSide?: 'front' | 'back';
  /**
   * Step 3 — display fields: left-slot display field key.
   * Rule 019 § 4.1 layer 3 of 4 — keep in sync with shared `templateSettingsSchema.leftField`.
   */
  leftField?: CardFieldKey;
  /**
   * Step 3 — display fields: right-slot display field key.
   * Rule 019 § 4.1 layer 3 of 4 — keep in sync with shared `templateSettingsSchema.rightField`.
   */
  rightField?: CardFieldKey;
  isPaid?: boolean;
  /**
   * Step 3 — Stamp grid: number of rows in the stamp grid (1..4).
   * Mirrors `shared/templateSettingsSchema.stampGridRows` (Rule 019 § 4.1 layer 3 of 4).
   * Used on stamp_card and multipass card types.
   */
  stampGridRows?: 1 | 2 | 3 | 4;
  /**
   * Step 3 — Stamp grid: icon manifest id (e.g. 'bell', 'fire').
   * Mirrors `shared/templateSettingsSchema.stampIconId` (Rule 019 § 4.1 layer 3 of 4).
   */
  stampIconId?: string;
  /**
   * Card description (PassCardPreviewBack Section 1). Max 200 chars per
   * shared schema.
   */
  description?: string;
  /**
   * Back fields shown as label/value rows (PassCardPreviewBack Section 4).
   * PassKit convention is one Label + Value per row.
   */
  backFields?: Array<{ label: string; value: string }>;
  /**
   * Dedicated link fields (PassCardPreviewBack Section 5). PassKit separates
   * `links` from `backFields` — they render in distinct UI areas. URL
   * validation lives in shared/logic/links.ts (UI-layer).
   */
  links?: Array<{ label: string; value: string }>;
  /**
   * Push-notification body shown after the user downloads the pass
   * (Passcreator "Initial message"). Max 50 chars per INITIAL_MESSAGE_MAX_LENGTH.
   */
  initialMessage?: string;

  locationsDisabled?: boolean;
  /**
   * Geolocation triggers for the pass. Each entry maps to one Apple Wallet
   * pkpass `relevantLocations` row (Passcreator API-aligned). Capped at 10
   * (LOCATIONS_MAX). Per-row shape (2026-09-06 refactor):
   *   - `name` (user-facing label)
   *   - `latitude` / `longitude` (REQUIRED — previously optional)
   *   - `relevantText` (optional lock-screen message; ≤ 100 chars)
   */
  locations?: Array<{
    name: string;
    latitude: number;
    longitude: number;
    relevantText?: string | null;
  }>;
  /**
   * Locations max distance in meters — pass-level setting (Passcreator
   * `locationsMaxDistance`). Bounded to [100, 1000] per Apple Wallet /
   * PassKit spec. `null` (= field absent) signals PassKit to use the
   * pass-type default (event/boarding → up to 1000 m; coupon/store/
   * membership → up to 100 m). User-explicit values are stored as
   * integers.
   */
  locationsMaxDistance?: number | null;
  notificationRadius?: number | null;
  /**
   * Stamp accrual: per_stamp (manual), per_visit, or per_spend.
   * Mirrors mu-plugins `_stamp_accrual_type` (camelCased).
   * Only used when cardType === 'stamp_card' | 'multipass'.
   * Type includes `| null` because zod schema uses `.nullable().optional()`
   * (frontend store uses null for "unselected").
   */
  stampAccrualMode?: 'per_stamp' | 'per_visit' | 'per_spend' | null;

  rewardName?: string;
  /**
   * Reward type: amount_off (fixed reduction) or percent_off (percentage reduction).
   * Mirrors mu-plugins `_stamp_reward_tiers_json[0].reward_type`.
   * Type includes `| null` because zod schema uses `.nullable().optional()`.
   */
  rewardType?: 'amount_off' | 'percent_off' | null;
  /**
   * Fixed amount (amount_off) or integer percentage (percent_off).
   * Mirrors mu-plugins `_stamp_reward_tiers_json[0].reward_value`.
   * `.positive()` is the contract — UI `setRewardValue` rejects ≤ 0.
   * Type includes `| null` because zod schema uses `.nullable().optional()`.
   */
  rewardValue?: number | null;

  maxDiscountAmount?: number | null;

  stampsPerVisitCount?: number | null;
  stampsPerVisitStamps?: number | null;

  stampsPerSpendAmount?: number | null;
  stampsPerSpendStamps?: number | null;
  /**
   * Gift-card currency amount per conversion unit. Integer >= 1; default 1.
   * Mirrors `shared/templateSettingsSchema.giftCardAmount`.
   */
  giftCardAmount?: number | null;
  /**
   * Gift-card points per conversion unit. Integer >= 1; default 1.
   * Mirrors `shared/templateSettingsSchema.giftCardPoints`.
   */
  giftCardPoints?: number | null;
  /**
   * Minimum issuable gift-card points. Integer >= 1; default 1.
   * Mirrors `shared/templateSettingsSchema.giftCardDesignMinPoints`.
   */
  giftCardDesignMinPoints?: number | null;
  /**
   * Maximum issuable gift-card points. Integer >= 1; default 999_999_999.
   * Mirrors `shared/templateSettingsSchema.giftCardDesignMaxPoints`.
   */
  giftCardDesignMaxPoints?: number | null;
  /**
   * Minimum points purchased per transaction. Integer >= 1; default 100.
   * Mirrors `shared/templateSettingsSchema.giftCardCheckoutMinPoints`.
   */
  giftCardCheckoutMinPoints?: number | null;
  /**
   * Maximum points purchased per transaction. Integer >= 1; default 10_000.
   * Mirrors `shared/templateSettingsSchema.giftCardCheckoutMaxPoints`.
   */
  giftCardCheckoutMaxPoints?: number | null;
  /**
   * Minimum payment per transaction. Integer >= 1; default 100.
   * Mirrors `shared/templateSettingsSchema.giftCardCheckoutMinAmount`.
   */
  giftCardCheckoutMinAmount?: number | null;
  /**
   * Maximum payment per transaction. Integer >= 1; default 10_000.
   * Mirrors `shared/templateSettingsSchema.giftCardCheckoutMaxAmount`.
   */
  giftCardCheckoutMaxAmount?: number | null;

  earningMode?: 'based_on_points' | 'based_on_visits' | 'based_on_spending' | null;
  /**
   * Reward tiers (at most five).
   * Mirrors mu-plugins `_reward_program_tiers_json` (which uses an array; SAOME-REBUILD
   * also uses an array but capped at 5 tiers per user spec 2026-09-09).
   *
   * Each tier shape:
   *   - `name` (1..40 chars): tier name shown on the pass.
   *   - `threshold` (≥ 1): points required to unlock the tier.
   *   - `rewardType` ('amount_off' | 'percent_off'): cash discount or percentage.
   *   - `rewardValue` (> 0): cash amount or percentage integer.
   *   - `maxDiscountAmount` (≥ 0 or null): cap for percent_off mode; null = no cap.
   *   - `pointsPerVisit` (≥ 1 or null): only meaningful when card-wide
   *       earningMode is 'based_on_visits'. Points awarded per visit (this tier).
   *   - `pointsPerSpendAmount` (> 0 or null): only meaningful when card-wide
   *       earningMode is 'based_on_spending'. Trigger spend threshold (this tier).
   *   - `pointsPerSpendPoints` (≥ 1 or null): only meaningful when card-wide
   *       earningMode is 'based_on_spending'. Points awarded when spend
   *       threshold is hit (this tier).
   */
  rewardTiers?: Array<{
    name: string;
    threshold: number;
    rewardType: 'amount_off' | 'percent_off';
    rewardValue: number;
    maxDiscountAmount?: number | null;
    pointsPerVisit?: number | null;
    pointsPerSpendAmount?: number | null;
    pointsPerSpendPoints?: number | null;
  }>;
  /**
   * Card-wide expiry toggle (2026-09-13). When `false` (default), the
   * membership tier has no expiry (lifetime membership). When `true`,
   * each tier must specify `durationType` (monthly / yearly) + the
   * corresponding cost. Frontend store: `setHasExpiry(false)` ALSO clears
   * all per-tier `durationType` / `monthlyCost` / `yearlyCost` so no
   * stale data leaks.
   */
  hasExpiry?: boolean;

  membershipTiers?: Array<{
    name: string;
    durationType?: 'monthly' | 'yearly' | null;
    monthlyCost?: number | null;
    yearlyCost?: number | null;
    lifetimeCost?: number | null;
    rewards?: Array<{ label: string; value: string }>;
  }>;

  membershipExpiryMode?: 'custom_days' | 'specific_date' | null;

  membershipCustomExpiryDays?: number | null;

  membershipSpecificExpiryDate?: string | null;
  /**
   * Cashback tiers (at most five).
   * Mirrors mu-plugins cashback-tier structure.
   *
   * Each tier shape:
   *   - `name` (1..40 chars): tier name shown on the pass.
   *   - `thresholdSpend` (≥ 0): cumulative spending required to qualify.
   *       0 = default tier (everyone qualifies without accumulation).
   *   - `cashbackPercent` (1..100 integer): cashback percentage.
   */
  cashbackTiers?: Array<{
    name: string;
    thresholdSpend: number;
    cashbackPercent: number;
  }>;
  /**
   * Discount tiers (at most five).
   *
   * Each tier shape:
   *   - `name` (1..40 chars): tier name shown on the pass.
   *   - `thresholdSpend` (≥ 0): cumulative spending required to qualify.
   *       0 = default tier (everyone qualifies without accumulation).
   *   - `discountPercent` (1..100 integer): discount percentage.
   */
  discountTiers?: Array<{
    name: string;
    thresholdSpend: number;
    discountPercent: number;
  }>;

  discountCustomExpiryDays?: number | null;

  discountSpecificExpiryDate?: string | null;

  couponDiscountType?: 'amount_off' | 'percent_off' | null;

  couponDiscountAmount?: number | null;
  /**
   * Coupon percentage, used only when couponDiscountType is percent_off.
   * Integer in [COUPON_PERCENT_MIN=1, COUPON_PERCENT_MAX=100].
   * Null when unset or cleared after switching to amount_off.
   */
  couponDiscountPercent?: number | null;

  couponIssueCount?: number;
  /**
   * Multipass tiers (at most MAX_MULTIPASS_TIERS=5).
   *
   * Each tier shape:
   *   - `name` (1..MULTIPASS_TIER_NAME_MAX_LENGTH=40 chars): tier name.
   *   - `stampsNeeded` (≥ 0, ≤ MULTIPASS_STAMPS_NEEDED_MAX=999): stamps
   *       required to unlock the tier reward. 0 = welcome reward granted at registration
   *       (immediate reward on download). NO enforcement of monotonic
   *       order — tenant design freedom (user decision 2026-09-19).
   *   - `rewardType` ('amount_off' | 'percent_off' | null): null when
   *       user hasn't picked a type.
   *   - `rewardValue` (> 0 or null): cash amount for amount_off;
   *       percentage integer 1-100 for percent_off. null when type is null.
   */
  multipassTiers?: Array<{
    name: string;
    stampsNeeded: number;
    /**
     * Reward type ('amount_off' | 'percent_off' | null). Optional in
     * the DB interface to match the zod schema's `.nullable().optional()`
     * — the frontend may emit `undefined` when the user hasn't picked a
     * type. Mirrors `rewardValue` (also optional).
     */
    rewardType?: 'amount_off' | 'percent_off' | null;
    /**
     * Reward value (> 0 or null). Optional in the DB interface to match
     * the zod schema's `.nullable().optional()` — null means "user hasn't
     * picked a value yet"; undefined means "field not present in payload".
     */
    rewardValue?: number | null;

    maxDiscountAmount?: number | null;

    perVisitCount?: number | null;
    perVisitStamps?: number | null;
    perSpendAmount?: number | null;
    perSpendStamps?: number | null;
  }>;

  multipassAccrualMode?: 'per_stamp' | 'per_visit' | 'per_spend' | null;
  tableCard?: {
    elements: Array<
      | {
          id: string;
          type: 'text';
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          zIndex: number;
          text: string;
          fontSize: number;
          fontWeight: 'normal' | 'bold';
          color: string;
        }
      | {
          id: string;
          type: 'image';
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          zIndex: number;
          imageKey: string;
        }
      | {
          id: string;
          type: 'shape';
          shape: 'rect' | 'circle' | 'line' | 'triangle' | 'ellipse' | 'polygon';
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          zIndex: number;
          fill: string;
          cornerRadius?: number;
          stroke?: string;
          strokeWidth?: number;
          points?: number[];
          vertexCount?: number;
        }
      | {
          id: string;
          type: 'qrcode';
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          zIndex: number;

          value: string;

          fgColor: string;

          bgColor: string;

          errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H';
        }
    >;
    background: {
      type: 'solid' | 'gradient';
      color?: string;
      gradient?: { from: string; to: string; angle: number };
    };
    bleedMm: 3 | 5 | 10;
    exportKey?: string;
    lastExportedAt?: string;
  };
  [key: string]: unknown;
}

export interface CreateTemplateInput {

  id?: string;
  tenantId: string;
  name?: string;
  /** Card type. NULL = user has not selected a type yet. */
  cardType?: CardType;
  settings?: Partial<TemplateSettings>;
}

export interface UpdateTemplateInput {
  name?: string;
  cardType?: CardType;
  settings?: Partial<TemplateSettings>;
  status?: 'draft' | 'published' | 'abandoned';
}

export async function insertTemplate(
  sql: Sql,
  input: CreateTemplateInput,
): Promise<TemplatesRow> {
  const settingsToInsert = (input.settings ?? {}) as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = await (sql<TemplatesRow[]>`
    INSERT INTO templates (
      id,
      tenant_id,
      name,
      card_type,
      settings
    ) VALUES (
      ${input.id ?? sql`gen_random_uuid()`},
      ${input.tenantId},
      ${input.name ?? '未命名卡片'},
      ${input.cardType ?? null},
      ${sql.json(settingsToInsert)}
    )
    RETURNING id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
  ` as any);
  if (!rows[0]) {
    throw new Error('insertTemplate returned no rows');
  }
  return rows[0];
}

export async function findTemplateById(
  sql: Sql,
  id: string,
): Promise<TemplatesRow | undefined> {
  const rows = await sql<TemplatesRow[]>`
    SELECT id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
      FROM templates
     WHERE id = ${id}
     LIMIT 1
  `;
  return rows[0];
}

export async function findTemplatesByTenantId(
  sql: Sql,
  tenantId: string,
): Promise<TemplatesRow[]> {
  const rows = await sql<TemplatesRow[]>`
    SELECT id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
      FROM templates
     WHERE tenant_id = ${tenantId}
       AND status = 'published'
     ORDER BY created_at ASC, id ASC
  `;
  return rows;
}

/**
 * Update a template by ID.
 * Only updates fields that are explicitly provided.
 * When status is set to 'published', expires_at is automatically cleared.
 *
 * IMPORTANT: settings fields are MERGED with existing settings using JSONB's || operator
 * (PostgreSQL JSONB concatenation). This preserves existing fields that are not being
 * updated (e.g., Step 2 only updates logoText/issuerName without wiping Step 1's
 * cardType, and Step 3 only updates issuerLogo/iconImage without wiping Step 2 fields).
 *
 * Implementation note: postgres.js's tagged template injection handles the JSON string
 * safely — the right operand of || is interpolated via `${}` as a parameter, never
 * concatenated into the SQL string directly.
 *
 * Defensive unwrap of corrupted JSONB (Bug #8 + Bug #8.5 / 2026-08-31):
 * The existing `settings` column may have been corrupted by the previous REPLACE
 * bug into one of:
 *   - jsonb ARRAY of partial JSON strings (each push appended a step's payload)
 *     → NESTED unwrap: if `settings -> -1` is itself a jsonb string, parse with
 *       `((settings -> -1) #>> '{}')::jsonb`; if object, passthrough; else `'{}'`
 *       (Bug #8.5: the array tail is usually a string, NOT an object — naive
 *       `settings -> -1` returns a string and `string || object` re-corrupts)
 *   - jsonb STRING of partial JSON (legacy corruption)
 *     → unwrap with `(settings #>> '{}')::jsonb`
 *   - jsonb OBJECT (normal case)
 *     → passthrough
 * Without this defensive CASE WHEN, `corrupted_settings || new_payload` would
 * either grow the array (still corrupting) or yield a non-object type.
 */
export async function updateTemplate(
  sql: Sql,
  id: string,
  input: UpdateTemplateInput,
): Promise<TemplatesRow> {
  if (input.settings && Object.hasOwn(input.settings, STAMP_CAPACITY_REFRESH_KEY)) {
    stampCapacityRefreshJobSchema.parse(input.settings[STAMP_CAPACITY_REFRESH_KEY]);
  }
  if (
    input.name === undefined &&
    input.cardType === undefined &&
    input.settings === undefined &&
    input.status === undefined
  ) {
    const existing = await findTemplateById(sql, id);
    if (!existing) {
      throw new Error('updateTemplate: template not found');
    }
    return existing;
  }
  const setName = input.name !== undefined ? sql`name = ${input.name}` : null;
  const setCardType = input.cardType !== undefined ? sql`card_type = ${input.cardType}` : null;
  const setSettings = input.settings !== undefined
    ? sql`settings = CASE jsonb_typeof(settings)
                WHEN 'object' THEN settings
                WHEN 'array'  THEN (
                  CASE jsonb_typeof(settings -> -1)
                    WHEN 'string' THEN ((settings -> -1) #>> '{}')::jsonb
                    WHEN 'object' THEN (settings -> -1)
                    ELSE '{}'::jsonb
                  END
                )
                WHEN 'string' THEN (settings #>> '{}')::jsonb
                ELSE settings
              END || ${sql.json(input.settings as any)}`
    : null;
  const setStatus = input.status !== undefined ? sql`status = ${input.status}` : null;
  const clauses = [setName, setCardType, setSettings, setStatus].filter(
    (c): c is NonNullable<typeof c> => c !== null,
  );

  const rows = await sql<TemplatesRow[]>`
    UPDATE templates
       SET ${clauses[0]}
       ${clauses.length > 1 ? sql`, ${clauses[1]}` : sql``}
       ${clauses.length > 2 ? sql`, ${clauses[2]}` : sql``}
       ${clauses.length > 3 ? sql`, ${clauses[3]}` : sql``}
     WHERE id = ${id}
    RETURNING id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
  `;

  if (!rows[0]) {
    throw new Error('updateTemplate: template not found');
  }
  return rows[0];
}

export async function touchExpiresAt(
  sql: Sql,
  id: string,
): Promise<TemplatesRow> {
  const rows = await sql<TemplatesRow[]>`
    UPDATE templates
       SET expires_at = now() + interval '24 hours'
     WHERE id = ${id}
       AND status = 'draft'
    RETURNING id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
  `;
  if (!rows[0]) {
    throw new Error('touchExpiresAt: template not found');
  }
  return rows[0];
}

export async function findLatestDraftByTenant(
  sql: Sql,
  tenantId: string,
): Promise<TemplatesRow | null> {
  const rows = await sql<TemplatesRow[]>`
    SELECT id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
      FROM templates
     WHERE tenant_id = ${tenantId}
       AND status = 'draft'
     ORDER BY updated_at DESC
     LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function deleteTemplate(sql: Sql, id: string): Promise<void> {
  await sql`DELETE FROM templates WHERE id = ${id}`;
}
