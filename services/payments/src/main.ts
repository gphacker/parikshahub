import { logger } from '@ph/shared';
import { start } from './app.js';

const svc = await start();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    logger.info({ signal }, 'shutting down');
    void svc.stop().finally(() => process.exit(0));
  });
}
