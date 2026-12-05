import { logger } from '@ph/shared';
import { start } from './app.js';

// `node dist/main.js` runs the API; `node dist/main.js worker` runs the admit-card worker (health endpoint only).
const role = process.argv[2] === 'worker' ? 'worker' : 'api';
const svc = await start(role === 'worker' ? { api: false, worker: {} } : {});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    logger.info({ signal, role }, 'shutting down');
    void svc.stop().finally(() => process.exit(0));
  });
}
