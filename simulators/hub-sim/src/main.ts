import { logger } from '@ph/shared';
import { createHubSim } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const { app } = createHubSim({
  loginUrl: `${process.env.REGISTRATION_URL ?? 'http://registration:3000'}/auth/login`,
  scanningUrl: process.env.SCANNING_URL ?? 'http://scanning:3000',
});
app.listen(port, () => logger.info({ port }, 'hub-sim listening'));
