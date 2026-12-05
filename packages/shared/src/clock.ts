import type { Redis } from 'ioredis';

/** A clock the system can be told about: tests and the scenario runner shift or freeze time for every process. */
export type ClockOverride = { mode: 'offset'; offsetMs: number } | { mode: 'frozen'; at: string };

export interface Clock {
  now(): Date;
  set(override: ClockOverride | null): Promise<void>;
  close(): Promise<void>;
}

const KEY = 'clock:override';
const CHANNEL = 'clock:changed';

function parseOverride(raw: string | null): ClockOverride | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ClockOverride;
    if (value.mode === 'offset' && Number.isFinite(value.offsetMs)) return value;
    if (value.mode === 'frozen' && !Number.isNaN(Date.parse(value.at))) return value;
  } catch {
    // fall through: a corrupt override must not stop time; real time is used instead
  }
  return null;
}

export async function createClock(redis: Redis): Promise<Clock> {
  let override = parseOverride(await redis.get(KEY));
  const subscriber = redis.duplicate();
  await subscriber.subscribe(CHANNEL);
  subscriber.on('message', (_channel, message) => {
    override = parseOverride(message);
  });

  return {
    now() {
      if (!override) return new Date();
      if (override.mode === 'frozen') return new Date(override.at);
      return new Date(Date.now() + override.offsetMs);
    },
    async set(next) {
      if (next) await redis.set(KEY, JSON.stringify(next));
      else await redis.del(KEY);
      override = next;
      await redis.publish(CHANNEL, next ? JSON.stringify(next) : '');
    },
    async close() {
      subscriber.disconnect();
      redis.disconnect();
    },
  };
}
