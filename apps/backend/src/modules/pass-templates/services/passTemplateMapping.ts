/**
 * Pure DB-row to Passcreator V2 template mapping; transport belongs to sync code.
 * Create and update use POST. Per-member values are supplied at issuance time.
 * Header semantics follow card type; membership name alone occupies primary.
 * Left/right selections occupy secondary fields in order, with {key} references.
 * Back-field labels and values remain user-authored, without translation.
 * Historical mapping changes are recorded in the comment-slimming decision log.
 */
import type { Sql } from '@/shared/db/client';
import type { TemplatesRow } from '@/modules/cards/db/templates';
import type { PassLanguage } from '@saome/shared/i18n/fieldLabels';
import {
  getFieldLabel,
  getFieldLabelMap,
  getHeaderField,
  HEADER_FIELD_TYPES,
} from '@saome/shared/i18n/fieldLabels';
import { CARD_FIELDS, type FieldSemanticType } from '@saome/shared/constants/card-fields';
import { getHeaderSlot } from '@saome/shared/constants/headerSlots';
import { resolveExpirySlotGuaranteesDate } from '@saome/shared/logic/passExpiry';
import type {
  PasscreatorAdditionalProperty,
  PasscreatorFieldType,
  PasscreatorTemplateBody,
} from '@/shared/lib/passcreator';

export interface MapTemplateToPasscreatorArgs {
  template: TemplatesRow;
  language: PassLanguage;
  r2PublicUrl: string;

  passTypeId?: string;

  /** Composed background key for stamp/multipass; otherwise use settings.backgroundImage. */
  stampImageKey?: string | null;

  /** SHA-256 byte hash; only proxy URLs receive its first 12 characters as a cache key. */
  stampImageByteHash?: string | null;
}

function normalizeHexColor(value: string | undefined | null): string {
  if (!value) return '';
  let v = value.trim();
  if (v.length === 0) return '';
  if (!v.startsWith('#')) v = `#${v}`;
  return v.toUpperCase();
}

function r2KeyToPublicUrl(
  key: string | undefined | null,
  r2PublicUrl: string,
  templateId: string,
  imageType: 'logo' | 'icon' | 'background' | 'stamp',
  fillCount?: number,
): string | null {
  if (!key) return null;
  if (/^https?:\/\//i.test(key)) return key; // legacy absolute URL — pass through
  const base = r2PublicUrl.replace(/\/$/, '');
  if (imageType === 'stamp') {
    return `${base}/api/pass-templates/${templateId}/stamp-image/${fillCount ?? 0}`;
  }
  return `${base}/api/pass-templates/${templateId}/${imageType}`;
}

function mapBarcodeFormat(barcodeType: TemplatesRow['settings']['barcodeType']): 'PKBarcodeFormatQR' | 'PKBarcodeFormatPDF417' {
  switch (barcodeType) {
    case 'pdf_417':
      return 'PKBarcodeFormatPDF417';
    case 'qr_code':
    case undefined:
    case null:
    default:
      return 'PKBarcodeFormatQR';
  }
}

const FACE_FIELD_TYPE_MAP: ReadonlyMap<string, FieldSemanticType> = new Map(
  CARD_FIELDS.map((f) => [f.key, f.semanticType]),
);

function mapFieldType(key: string | undefined | null): PasscreatorFieldType {
  if (!key) return 'text';
  const t = FACE_FIELD_TYPE_MAP.get(key) ?? HEADER_FIELD_TYPES[key];
  return (t ?? 'text') as PasscreatorFieldType;
}

function buildFieldRows(args: {
  fieldKey: TemplatesRow['settings']['leftField'] | TemplatesRow['settings']['rightField'];
  language: PassLanguage;
  cardType: TemplatesRow['card_type'];
  value: string;
}): { key: string; label: string; value: string } {
  const label = args.fieldKey
    ? getFieldLabel(args.fieldKey, args.language, args.cardType)
    : '';
  return {
    key: args.fieldKey ?? '',
    label: label ?? '',
    value: args.value,
  };
}

/** Preserve explicit schemes; infer mailto/tel only, and reject other scheme-less input. */
export function normalizeLinkUrl(value: string | undefined | null): string | null {
  if (!value) return null;
  const v = value.trim();
  if (v.length === 0) return null;
  if (/^[a-z][a-z0-9+\-.]*:/i.test(v)) {
    return v;
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    return `mailto:${v}`;
  }
  const strippedPhone = v.replace(/[\s\-()]/g, '');
  if (/^[\d+]+$/.test(strippedPhone)) {
    const digitCount = (strippedPhone.match(/\d/g) ?? []).length;
    if (digitCount >= 7) {
      return `tel:${v}`;
    }
  }
  return null;
}

export function mapTemplateToPasscreator(args: MapTemplateToPasscreatorArgs): PasscreatorTemplateBody {
  const { template, language, r2PublicUrl } = args;
  const s = template.settings ?? ({} as TemplatesRow['settings']);
  const name = (template.name && template.name.trim()) || s.logoText || 'Untitled Card';
  const headerEntry = getHeaderField(template.card_type, language);
  const headerSlot = getHeaderSlot(template.card_type);
  const isExpirySlot =
    headerSlot !== null &&
    (headerSlot.kind === 'member_expiry' ||
      headerSlot.kind === 'discount_expiry' ||
      headerSlot.kind === 'coupon_expiry');
  // Unlimited expiry requires text because the upstream date type rejects the sentinel.
  const expirySlotGuaranteesDate = isExpirySlot
    ? resolveExpirySlotGuaranteesDate(template.card_type, s)
    : true;
  const headerFields = headerEntry
    ? [{
        key: headerEntry.key,
        type: isExpirySlot && !expirySlotGuaranteesDate
          ? 'text'
          : mapFieldType(headerEntry.key),
        label: headerEntry.label,
        value: `{${headerEntry.key}}`,
      }]
    : [];
  const primaryFields: { key: string; label: string; value: string; type: PasscreatorFieldType }[] = [];
  if (template.card_type === 'membership_card') {
    primaryFields.push({
      key: 'memberName',
      type: mapFieldType('memberName'),
      label: getFieldLabel('memberName', language, 'membership_card') ?? '',
      value: '{memberName}',
    });
  }
  const secondaryFields: { key: string; label: string; value: string; type: PasscreatorFieldType }[] = [];
  for (const slotKey of [s.leftField, s.rightField]) {
    if (!slotKey) continue;
    secondaryFields.push({
      key: slotKey,
      type: mapFieldType(slotKey),
      label: getFieldLabel(slotKey, language, template.card_type) ?? '',
      value: `{${slotKey}}`,
    });
  }
  const backFields = template.card_type === 'membership_card'
    ? (s.membershipTiers ?? []).flatMap((tier) =>
        (tier.rewards ?? [])
          .filter((r) => r.label.length > 0 || r.value.length > 0)
          .map((r) => ({ key: '' as const, type: 'text' as const, label: r.label, value: r.value })),
      )
    : (s.backFields ?? []).map((row) => ({
        key: '' as const,
        type: 'text' as const,
        label: row.label,
        value: row.value,
      }));
  // Empty membership tiers fall back to authored back fields to preserve existing content.
  const finalBackFields =
    template.card_type === 'membership_card' &&
    backFields.length === 0 &&
    (s.backFields ?? []).length > 0
      ? (s.backFields ?? []).map((row) => ({
          key: '' as const,
          type: 'text' as const,
          label: row.label,
          value: row.value,
        }))
      : backFields;

  return {
    passTypeId: args.passTypeId ?? 'pass.saome.org.passcreator',

    type: 'storeCard',
    name,

    logoText: s.logoText ?? '',
    description: s.description ?? '',
    organizationName: s.issuerName ?? '',
    colors: {
      backgroundColor: normalizeHexColor(s.backgroundColor),
      foregroundColor: normalizeHexColor(s.textColor),
    },

    barcode: {
      format: mapBarcodeFormat(s.barcodeType),
      // `{autoGeneratedId}` is the placeholder Passcreator substitutes with
      // the per-pass id. `useAutoIdForValue` WITHOUT this placeholder
      // resolves to the literal string "no value given" and the Apple
      // Wallet pass renders an empty barcode box (2026-12-13 incident:
      // pass.json had `"message": ""`).
      value: '{autoGeneratedId}',
      // Passcreator only fills the alt text when `alternativeText` carries
      // the same placeholder. Without it, `useAutoIdForAlternativeText`
      // resolves to nothing and the wallet renders the barcode with no
      // digits underneath (2026-12-13).
      alternativeText: '{autoGeneratedId}',
      // All four auto-id flags must be ON together. `useAutoIdForValue`
      // alone gives every pass the SAME barcode, and leaves the
      // alternative text empty. The legacy WordPress engine sent exactly
      // these four flags (SAOME-Passcreator-Engine/modules/
      // passcreator-template.php).
      useAutoIdForValue: true,
      valueDifferentForEachPass: true,
      useAutoIdForAlternativeText: true,
      alternativeTextDifferentForEachPass: true,
    },
    images: (() => {
      const out: Record<string, string | boolean> = {};
      const iconUrl = r2KeyToPublicUrl(s.iconImage, r2PublicUrl, template.id, 'icon');
      const logoUrl = r2KeyToPublicUrl(s.issuerLogo, r2PublicUrl, template.id, 'logo');
      const isStampishCardType =
        template.card_type === 'stamp_card' || template.card_type === 'multipass';
      const hasStampKey =
        isStampishCardType &&
        typeof args.stampImageKey === 'string' &&
        args.stampImageKey.length > 0;
      const hasStampHash =
        typeof args.stampImageByteHash === 'string' && args.stampImageByteHash.length > 0;
      const baseStampUrl = hasStampKey
        ? r2KeyToPublicUrl(args.stampImageKey!, r2PublicUrl, template.id, 'stamp',  0)
        : null;
      const normalizedProxyBase = r2PublicUrl.replace(/\/$/, '');
      const isOurProxyUrl = (url: string) => url.startsWith(normalizedProxyBase);
      const stampUrlWithCacheBust =
        baseStampUrl && hasStampHash && isOurProxyUrl(baseStampUrl)
          ? `${baseStampUrl}?v=${args.stampImageByteHash!.slice(0, 12)}`
          : baseStampUrl;
      const stripUrl =
        stampUrlWithCacheBust ??
        r2KeyToPublicUrl(s.backgroundImage, r2PublicUrl, template.id, 'background');
      if (iconUrl) out.icon = iconUrl;
      if (logoUrl) {
        out.logo = logoUrl;
        out.logoHidden = false;
      }
      if (stripUrl) {
        out.background = stripUrl;
        out.backgroundHidden = false;
      }
      // Per-pass background uploads remain enabled; template background is the fallback.
      out.backgroundDifferentForEachPass = true;
      return out;
    })(),
    fields: {
      headerFields,
      primaryFields,
      secondaryFields,

      auxiliaryFields: [],
      backFields: finalBackFields,
    },

    links: (s.links ?? [])
      .flatMap((row): { label: string; value: string }[] => {
        const normalized = normalizeLinkUrl(row.value);
        return normalized ? [{ label: row.label, value: normalized }] : [];
      })
      .slice(0, MAX_PASS_LINKS),

    locationsDisabled: s.locationsDisabled === true,
    ...(s.locationsDisabled === true
      ? {}
      : {
          locations: (s.locations ?? []).map((loc) => {
            const out: { latitude: number; longitude: number; relevantText?: string; name?: string } = {
              latitude: loc.latitude,
              longitude: loc.longitude,
            };
            if (loc.relevantText != null && loc.relevantText.length > 0) {
              out.relevantText = loc.relevantText;
            }
            if (loc.name && loc.name.length > 0) {
              out.name = loc.name;
            }
            return out;
          }),
        }),

    ...(s.initialMessage && s.initialMessage.length > 0
      ? { initialMessage: s.initialMessage }
      : {}),

    ...(s.locationsMaxDistance != null
      ? { locationsMaxDistance: s.locationsMaxDistance }
      : {}),

    additionalProperties: buildAdditionalProperties({
      backFields: s.backFields ?? [],
      links: s.links ?? [],
      slotKeys: {
        header: headerEntry?.key,
        left: s.leftField ?? null,
        right: s.rightField ?? null,
        primary: primaryFields[0]?.key ?? null,
      },
    }),
  };
}

const MAX_PASS_LINKS = 4;

/** Slot references and at most four normalized links; back rows stay in backFields. */
export function buildAdditionalProperties(args: {
  backFields: TemplatesRow['settings']['backFields'];
  links: TemplatesRow['settings']['links'];

  slotKeys?: {
    header?: string | null;
    left?: string | null;
    right?: string | null;
    primary?: string | null;
  };
}): PasscreatorAdditionalProperty[] {
  const out: PasscreatorAdditionalProperty[] = [];
  for (const k of [
    args.slotKeys?.header,
    args.slotKeys?.left,
    args.slotKeys?.right,
    args.slotKeys?.primary,
  ]) {
    if (!k) continue;
    const fieldType = mapFieldType(k);
    const propertyType: PasscreatorAdditionalProperty['type'] = fieldType === 'number' ? 'number' : 'text';
    out.push({
      name: k,
      placeholder: `{${k}}`,
      type: propertyType,
      required: false,
      hidden: false,
    });
  }
  const links = (args.links ?? []).filter((row) => normalizeLinkUrl(row.value) !== null);
  if (links.length > MAX_PASS_LINKS) {
    console.warn(
      `[passTemplateMapping] links count ${links.length} exceeds the ${MAX_PASS_LINKS}-link cap; ` +
        `overflow will be dropped from additionalProperties + top-level links.`,
    );
  }
  for (const row of links.slice(0, MAX_PASS_LINKS)) {
    const name = derivePropertyName(row.label, row.value);
    if (name === null) continue;
    out.push({
      name,
      placeholder: `{${name}}`,
      type: 'url',
      required: false,
      hidden: false,
    });
  }

  return out;
}

function derivePropertyName(label: string | undefined | null, value: string | undefined | null): string | null {
  const trimmedLabel = (label ?? '').trim();
  if (trimmedLabel.length > 0) return trimmedLabel;
  const trimmedValue = (value ?? '').trim();
  if (trimmedValue.length === 0) return null;
  const slug = slugify(trimmedValue, 30);
  return slug.length > 0 ? slug : null;
}

function slugify(input: string, maxLength: number): string {
  const slug = input
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_.\-]/gu, '')
    .slice(0, maxLength)
    .replace(/^[_.]+|[_.]+$/g, ''); // strip leading / trailing separators
  return slug;
}

export { getFieldLabelMap, getHeaderField };
