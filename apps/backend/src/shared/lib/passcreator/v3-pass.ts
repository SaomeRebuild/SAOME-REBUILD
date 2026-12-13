/**
 * Passcreator V3 issuance, lookup, list, and verified value-update boundary.
 * Create uses data.downloadPage; read/list use data.linkToPassPage.
 * Runtime values share the data envelope with holder fields.
 * Placeholder barcode strings normalize to null and must never be persisted.
 */
import { BadGatewayError } from '../saomeError';
import { UNLIMITED_EXPIRY_VALUE } from '@saome/shared/constants/headerSlots';
import {
  TYPE_DOWNGRADED_TEXT_FIELDS,
  type CardFieldKey,
} from '@saome/shared/constants/card-fields';
import type { HeaderSlotPasscreatorKey } from '@saome/shared/constants/headerSlots';
import { requireEnv } from './env';
import { passcreatorFetch } from './transport';
import {
  type PassIssueHolderData,
  type PassIssueResponse,
  type PassBackfillResponse,
  type PasscreatorPassValues,
  type PassUpdateResult,
  BARCODE_VALUE_PLACEHOLDERS,
} from './v3-pass-types';

function normalizeBarcodeValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return BARCODE_VALUE_PLACEHOLDERS.has(raw) ? null : raw;
}

function extractPassIssueData(parsed: unknown): PassIssueResponse | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  const data = obj.data;
  if (typeof data === 'object' && data !== null) {
    const d = data as Record<string, unknown>;
    if (
      typeof d.identifier === 'string' &&
      typeof d.downloadPage === 'string' &&
      typeof d.iPhoneUri === 'string' &&
      typeof d.androidUri === 'string'
    ) {
      return {
        identifier: d.identifier,
        downloadPage: d.downloadPage,
        iPhoneUri: d.iPhoneUri,
        androidUri: d.androidUri,
        barcodeValue: normalizeBarcodeValue(d.barcodeValue),
      };
    }
  }
  const legacyLink =
    (typeof obj.linkToPassPage === 'string' && obj.linkToPassPage) ||
    (typeof obj.downloadPage === 'string' && obj.downloadPage) ||
    null;
  if (typeof obj.identifier === 'string' && legacyLink !== null) {
    return {
      identifier: obj.identifier,
      downloadPage: legacyLink,
      iPhoneUri: legacyLink,
      androidUri: legacyLink,
      barcodeValue: normalizeBarcodeValue(obj.barcodeValue),
    };
  }
  return null;
}

export async function issuePass(
  env: unknown,
  passcreatorTemplateId: string,
  holder: PassIssueHolderData,
  values?: PasscreatorPassValues,
): Promise<PassIssueResponse> {
  const e = requireEnv(env);
  const runtimeData: Record<string, string | number> = { ...(values?.properties ?? {}) };
  if (values?.expirationDate !== undefined) {
    runtimeData.expirationDate = values.expirationDate;
  }
  const createDroppableKeys = Object.keys(runtimeData).filter(
    (key) =>
      TYPE_DOWNGRADED_TEXT_FIELDS.has(key as CardFieldKey | HeaderSlotPasscreatorKey) &&
      typeof runtimeData[key] === 'string',
  );

  const buildCreateBody = (
    data: Record<string, string | number>,
  ): Record<string, unknown> => ({
    data: {
      templateId: passcreatorTemplateId,
      memberName: holder.name,
      phone: holder.phone,
      birthday: holder.birthday,
      email: holder.email,
      ...(holder.memberLevel !== undefined
        ? { memberLevel: holder.memberLevel }
        : {}),
      ...data,
    },
  });

  let result: unknown;
  try {
    result = await passcreatorFetch(e, '/api/v3/pass?async=false', {
      method: 'POST',
      body: buildCreateBody(runtimeData),
    });
  } catch (err) {
    const isUpstream400 =
      err instanceof BadGatewayError && err.details?.upstreamStatus === 400;
    if (!isUpstream400 || createDroppableKeys.length === 0) throw err;

    const retryData: Record<string, string | number> = { ...runtimeData };
    for (const key of createDroppableKeys) {
      delete retryData[key];
    }
    try {
      result = await passcreatorFetch(e, '/api/v3/pass?async=false', {
        method: 'POST',
        body: buildCreateBody(retryData),
      });
    } catch {
      throw err;
    }
  }

  const parsed = extractPassIssueData(result);
  if (parsed === null) {
    throw new BadGatewayError({
      upstream: 'passcreator',
      upstreamBody: `issue response missing identifier+downloadPage (expected data.identifier+data.downloadPage per https://developer.passcreator.com/en/api/v3/pass): ${JSON.stringify(result)}`,
    });
  }
  return parsed;
}

function extractBackfillBarcodeValue(
  barcodeValue: unknown,
  autoGenId: unknown,
): string | null {
  const fromBarcode = normalizeBarcodeValue(barcodeValue);
  if (fromBarcode !== null) return fromBarcode;
  const fromAutoGen = normalizeBarcodeValue(autoGenId);
  return fromAutoGen;
}

function extractPassBackfillData(parsed: unknown): PassBackfillResponse | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  const data = obj.data;
  if (typeof data === 'object' && data !== null) {
    const d = data as Record<string, unknown>;
    if (typeof d.identifier === 'string' && typeof d.linkToPassPage === 'string') {
      const autoGenId = d.generatedId ?? d.autoGeneratedId;
      return {
        identifier: d.identifier,
        downloadPage: d.linkToPassPage,
        iPhoneUri: typeof d.iPhoneUri === 'string' ? d.iPhoneUri : null,
        androidUri: typeof d.androidUri === 'string' ? d.androidUri : null,
        barcodeValue: extractBackfillBarcodeValue(d.barcodeValue, autoGenId),
      };
    }
  }
  return null;
}

export async function getPassByIdentifier(
  env: unknown,
  identifier: string,
): Promise<PassBackfillResponse> {
  const e = requireEnv(env);
  const result = await passcreatorFetch(
    e,
    `/api/v3/pass/${encodeURIComponent(identifier)}`,
    { method: 'GET' },
  );
  const parsed = extractPassBackfillData(result);
  if (parsed === null) {
    throw new BadGatewayError({
      upstream: 'passcreator',
      upstreamBody: `single-pass GET response missing identifier+linkToPassPage (expected data.identifier+data.linkToPassPage per https://developer.passcreator.com/en/api/v3/pass): ${JSON.stringify(result)}`,
    });
  }
  return parsed;
}

export async function listPasses(
  env: unknown,
  options: { templateId: string; identifier?: string },
): Promise<PassBackfillResponse[]> {
  const e = requireEnv(env);
  const params = new URLSearchParams();
  params.set('templateId', options.templateId);
  if (options.identifier !== undefined) {
    params.set('identifier', options.identifier);
  }
  const path = `/api/v3/pass?${params.toString()}`;

  const result = await passcreatorFetch(e, path, { method: 'GET' });

  if (typeof result !== 'object' || result === null) return [];
  const obj = result as Record<string, unknown>;
  const data = obj.data;
  if (!Array.isArray(data)) return [];
  const out: PassBackfillResponse[] = [];
  for (const rawItem of data) {
    if (typeof rawItem !== 'object' || rawItem === null) continue;
    const item = rawItem as Record<string, unknown>;
    if (typeof item.identifier !== 'string') continue;
    if (typeof item.linkToPassPage !== 'string') continue;
    if (
      options.identifier !== undefined &&
      item.identifier !== options.identifier
    ) {
      continue;
    }
    const autoGenId = item.generatedId ?? item.autoGeneratedId;
    out.push({
      identifier: item.identifier,
      downloadPage: item.linkToPassPage,
      iPhoneUri: typeof item.iPhoneUri === 'string' ? item.iPhoneUri : null,
      androidUri: typeof item.androidUri === 'string' ? item.androidUri : null,
      barcodeValue: extractBackfillBarcodeValue(item.barcodeValue, autoGenId),
    });
  }
  return out;
}

function normalizeComparableValue(value: unknown): string | null {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  return String(value);
}

export async function updatePassValues(
  env: unknown,
  identifier: string,
  values: PasscreatorPassValues,
): Promise<PassUpdateResult> {
  const e = requireEnv(env);
  const data: Record<string, string | number> = { ...values.properties };
  if (values.expirationDate !== undefined) {
    data.expirationDate = values.expirationDate;
  }
  const sentinelKeys = Object.keys(data).filter(
    (key) => data[key] === UNLIMITED_EXPIRY_VALUE,
  );
  const typeDowngradedKeys = Object.keys(data).filter(
    (key) =>
      TYPE_DOWNGRADED_TEXT_FIELDS.has(key as CardFieldKey | HeaderSlotPasscreatorKey) &&
      typeof data[key] === 'string',
  );
  // Older templates may reject text values in numeric/date slots; retry once on 400.
  // Dropped keys are still read back and compared, so degraded writes cannot pass silently.
  const droppableKeys = [...sentinelKeys, ...typeDowngradedKeys];
  let degraded = false;

  try {
    await passcreatorFetch(
      e,
      `/api/v3/pass/${encodeURIComponent(identifier)}?async=false`,
      {
        method: 'PATCH',
        body: { data },
      },
    );
  } catch (err) {
    const isUpstream400 =
      err instanceof BadGatewayError && err.details?.upstreamStatus === 400;
    if (!isUpstream400 || droppableKeys.length === 0) throw err;

    const retryData: Record<string, string | number> = { ...data };
    for (const key of droppableKeys) {
      delete retryData[key];
    }
    try {
      await passcreatorFetch(
        e,
        `/api/v3/pass/${encodeURIComponent(identifier)}?async=false`,
        {
          method: 'PATCH',
          body: { data: retryData },
        },
      );
      degraded = true;
    } catch {
      throw err;
    }
  }
  const mismatchedFields: string[] = [];
  try {
    const readBack = await passcreatorFetch(
      e,
      `/api/v3/pass/${encodeURIComponent(identifier)}`,
      { method: 'GET' },
    );
    const upstream = extractUpdateReadBack(readBack);

    for (const [key, sent] of Object.entries(values.properties)) {
      const got = upstream.properties[key];
      const sentNormalized = normalizeComparableValue(sent);
      const gotNormalized = normalizeComparableValue(got);
      if (gotNormalized === null) {
        mismatchedFields.push(key);
        continue;
      }
      if (sentNormalized !== gotNormalized) {
        mismatchedFields.push(key);
      }
    }

    if (values.expirationDate !== undefined) {
      const got = normalizeComparableValue(upstream.expirationDate);
      if (got === null || got !== normalizeComparableValue(values.expirationDate)) {
        mismatchedFields.push('expirationDate');
      }
    }
  } catch {
    return {
      identifier,
      verified: false,
      mismatchedFields: Object.keys(values.properties),
      degraded,
    };
  }

  return {
    identifier,
    verified: mismatchedFields.length === 0,
    mismatchedFields,
    degraded,
  };
}

/**
 * Write the per-pass barcode (and its alternative text) back onto an
 * already-issued pass.
 *
 * Why this exists: a template with `useAutoIdForValue=true` makes
 * Passcreator generate the barcode, but the V3 CREATE response often
 * returns a placeholder for it ("no value specified" → normalized to
 * null) while the real value only surfaces later as `generatedId` /
 * `autoGeneratedId`. Persisting that value in the SAOME DB is not
 * enough: the wallet pass itself keeps rendering whatever the create
 * call produced. The legacy WordPress engine solved this by PATCHing
 * `barcodeValue` + `barcodeAlternativeText` right after creation
 * (SAOME-Passcreator-Engine/modules/passcreator-pass.php).
 *
 * This is intentionally NOT part of `updatePassValues`: that function
 * owns template-bound runtime properties and verifies them via
 * read-back of `genericProperties`, which does not carry the barcode.
 *
 * @param env        Worker bindings (Passcreator API key).
 * @param identifier Per-pass identifier returned by `issuePass`.
 * @param barcode    The real barcode value. Also used as the alt text.
 * @returns `true` when Passcreator accepted the PATCH.
 */
export async function writeBackPassBarcode(
  env: unknown,
  identifier: string,
  barcode: string,
): Promise<boolean> {
  if (barcode === '') return false;
  const e = requireEnv(env);
  await passcreatorFetch(
    e,
    `/api/v3/pass/${encodeURIComponent(identifier)}?async=false`,
    {
      method: 'PATCH',
      body: {
        data: {
          barcodeValue: barcode,
          barcodeAlternativeText: barcode,
        },
      },
    },
  );
  return true;
}

/**
 * Override the STRIP image of one already-issued pass.
 *
 * Why this is separate from `updatePassValues`: the strip image is not a
 * template-bound runtime property. It is a per-pass visual override
 * (`data.urlToBackground`, see `Passcreator/V3 end point/Pass/update-a-pass.md`),
 * and the read-back verification in `updatePassValues` only compares
 * `genericProperties` -- an image URL therefore cannot be verified the same
 * way, and folding it into that contract would make every caller carry it.
 *
 * Preconditions owned by the caller:
 *   - The template must have `images.backgroundDifferentForEachPass = true`
 *     (the SAOME mapping always emits it), otherwise Passcreator ignores
 *     the per-pass override.
 *   - The URL must be publicly fetchable by Passcreator (the SAOME R2 proxy).
 *
 * @param env             Worker bindings (Passcreator API key).
 * @param identifier      Per-pass identifier returned by `issuePass`.
 * @param urlToBackground Public URL of the composed stamp card PNG.
 * @returns `true` when Passcreator accepted the PATCH.
 */
export async function updatePassBackground(
  env: unknown,
  identifier: string,
  urlToBackground: string,
): Promise<boolean> {
  if (urlToBackground === '') return false;
  const e = requireEnv(env);
  await passcreatorFetch(
    e,
    `/api/v3/pass/${encodeURIComponent(identifier)}?async=false`,
    {
      method: 'PATCH',
      body: { data: { urlToBackground } },
    },
  );
  return true;
}

function extractUpdateReadBack(parsed: unknown): {
  properties: Record<string, unknown>;
  expirationDate?: unknown;
} {
  const empty = { properties: {} as Record<string, unknown> };
  if (typeof parsed !== 'object' || parsed === null) return empty;
  const obj = parsed as Record<string, unknown>;
  const data = obj.data;
  if (typeof data !== 'object' || data === null) return empty;
  const d = data as Record<string, unknown>;

  const generic = d.genericProperties;
  const properties =
    typeof generic === 'object' && generic !== null
      ? (generic as Record<string, unknown>)
      : {};

  const out: {
    properties: Record<string, unknown>;
    expirationDate?: unknown;
  } = { properties };

  if (d.expirationDate !== undefined) out.expirationDate = d.expirationDate;

  return out;
}
