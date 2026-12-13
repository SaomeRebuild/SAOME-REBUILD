import { Hono } from 'hono';
import type { HonoEnv } from '@/shared/types/bindings';
import { getDbForRequest } from '@/shared/db/client';
import { requireAuth, getAuthenticatedUser } from '@/shared/middleware/auth';
import { NotFoundError, ValidationError } from '@/shared/lib/saomeError';
import { scannerBackgroundRequestSchema } from '../schemas/request';
import { applyPassBackground } from '../services/scannerService';

/**
 * POST /api/scanner/operation/pass-background
 *
 * Points one holder's Wallet pass at the strip image the client just
 * uploaded. Split from `/operation` because the ledger commit must not
 * depend on the image pipeline succeeding: the client retries this alone.
 */
export const scannerPassBackgroundRoute = new Hono<HonoEnv>()
  .use('*', requireAuth)
  .post('/operation/pass-background', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user.tenantId) throw new NotFoundError('common.error.notFound', 'Tenant not found');
    const body = await c.req.json().catch(() => ({}));
    const parsed = scannerBackgroundRequestSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError('common.error.validationFailed', { issues: parsed.error.issues.map(i=>({path:i.path.join('.'), i18nKey:i.message})) });
    const sql = await getDbForRequest(c);
    return c.json(await applyPassBackground(sql, c.env, parsed.data, user.tenantId));
  });
