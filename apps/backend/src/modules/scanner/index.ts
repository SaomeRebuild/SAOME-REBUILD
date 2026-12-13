import { Hono } from 'hono';
import type { HonoEnv } from '@/shared/types/bindings';
import { scannerLookupRoute } from './routes/lookup';
import { scannerOperationRoute } from './routes/operation';
import { scannerPassBackgroundRoute } from './routes/passBackground';

/** Mounted at /api/scanner. All routes requireAuth + tenant scope. */
export const scannerModule = new Hono<HonoEnv>()
  .route('/', scannerLookupRoute)
  .route('/', scannerOperationRoute)
  .route('/', scannerPassBackgroundRoute);
export default scannerModule;
