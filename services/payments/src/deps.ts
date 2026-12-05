import type { Clock, Db } from '@ph/shared';
import type { GatewayClient } from './gatewayClient.js';

export interface Deps {
  db: Db;
  clock: Clock;
  gateway: GatewayClient;
}
