import { Hono } from 'hono';
import type { HonoEnv } from '@/shared/types/bindings';
import { getDbForRequest } from '@/shared/db/client';
import { requireAuth, getAuthenticatedUser } from '@/shared/middleware/auth';
import { NotFoundError, ValidationError } from '@/shared/lib/saomeError';
import { scannerLookupRequestSchema } from '../schemas/request';
import { lookupBySerial } from '../services/scannerService';

export const scannerLookupRoute = new Hono<HonoEnv>()
  .use('*', requireAuth)
  .post('/lookup', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user.tenantId) throw new NotFoundError('common.error.notFound', 'Tenant not found');
    const body = await c.req.json().catch(() => ({}));
    const parsed = scannerLookupRequestSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError('common.error.validationFailed', { issues: parsed.error.issues.map(i=>({path:i.path.join('.'), i18nKey:i.message})) });
    const sql = await getDbForRequest(c);
    return c.json(await lookupBySerial(sql, parsed.data.serial, user.tenantId, c.env.R2_PUBLIC_URL));
  });
