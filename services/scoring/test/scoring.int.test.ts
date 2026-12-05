import request from 'supertest';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnvelope, setFault, signToken, STREAMS, type Clock, type SheetRead } from '@ph/shared';
import { demoAnswerKey } from '@ph/sheet-codec';
import { start, type Started } from '../src/app.js';
import { failRunOnExhausted, WORKER_NAME } from '../src/worker.js';
import { handlers } from '../src/handlers.js';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
const realClock: Clock = { now: () => new Date(), set: async () => {}, close: async () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SHIFTS = [1, 2, 3] as const;
const PER_SHIFT = 6;

let svc: Started;
let crashes = 0;

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error('condition not reached');
}

const rows = async <T>(q: ReturnType<typeof sql>) => (await svc.db.execute(q)).rows as T[];
const ops = async () => `Bearer ${await signToken({ sub: 'ops', role: 'ops' })}`;
const candidate = async (id: string) => `Bearer ${await signToken({ sub: id, role: 'candidate' })}`;

/** A deterministic spread of answers: candidate i gets the first 10·(i+1) questions right, the rest wrong. */
function responsesFor(shift: 1 | 2 | 3, i: number): string {
  const key = demoAnswerKey(shift);
  return [...key].map((c, q) => (q < 10 * (i + 1) ? c : c === 'A' ? 'B' : 'A')).join('');
}

const sheets: SheetRead[] = SHIFTS.flatMap((shift) =>
  Array.from({ length: PER_SHIFT }, (_, i) => {
    const candidateId = `SC${shift}${String(i).padStart(3, '0')}`;
    return { sheetId: `S${shift}-${candidateId}`, candidateId, shift, responses: responsesFor(shift, i), imageKey: `k/${candidateId}`, imageSha256: 'f'.repeat(64) };
  }),
);

async function publishSheet(s: SheetRead) {
  await redis.xadd(STREAMS.scanning, '*', 'env', JSON.stringify(makeEnvelope('sheet.read', 1, s.sheetId, s, realClock)));
}

type Item = { correct: string[]; dropped: boolean };
function keyItems(edit: (shift: 1 | 2 | 3, qNo: number, item: Item) => Item = (_s, _q, i) => i) {
  return SHIFTS.flatMap((shift) => {
    const key = demoAnswerKey(shift);
    return Array.from({ length: 150 }, (_, q) => ({ shift, qNo: q + 1, ...edit(shift, q + 1, { correct: [key[q]!], dropped: false }) }));
  });
}

async function publishKey(kind: string, items: unknown[], reason = 'test') {
  return request(svc.app).post('/key-sets').set('Authorization', await ops()).send({ kind, reason, items });
}

async function runEnded(runId: string) {
  return until(async () => {
    const res = await request(svc.app).get(`/recompute-runs/${runId}`).set('Authorization', await ops());
    return ['DONE', 'FAILED'].includes(res.body.status) ? res.body : undefined;
  });
}

beforeAll(async () => {
  await redis.del(STREAMS.scanning, STREAMS.scoring);
  await setFault(redis, WORKER_NAME, null);
  svc = await start({
    listen: false,
    worker: {
      chunkSize: 2,
      exit: () => {
        crashes++;
        throw new Error('simulated worker crash');
      },
    },
    reconcileIntervalMs: 500,
  });
  await svc.queue.obliterate({ force: true });
  await svc.db.execute(
    sql`TRUNCATE scoring.key_set_version, scoring.key_item, scoring.sheet_proj, scoring.score, scoring.recompute_run, scoring.recompute_chunk,
        scoring.normalisation_version, scoring.normalised_mark, scoring.outbox, scoring.inbox`,
  );
  for (const s of sheets) await publishSheet(s);
  await until(async () => Number((await rows<{ n: string }>(sql`SELECT count(*) AS n FROM scoring.sheet_proj`))[0]!.n) === sheets.length);
});
afterAll(async () => {
  await setFault(redis, WORKER_NAME, null);
  await svc.stop();
  redis.disconnect();
});

describe('key sets and recompute', () => {
  it('refuses a key-set without exactly 3 × 150 items (400)', async () => {
    expect((await publishKey('PROVISIONAL', keyItems().slice(1))).status).toBe(400);
  });

  it('scores every sheet and normalises after a provisional key, through a worker crash', async () => {
    await setFault(redis, WORKER_NAME, 3);
    const res = await publishKey('PROVISIONAL', keyItems());
    expect(res.status).toBe(201);
    const run = await runEnded(res.body.runId);
    expect(run.status).toBe('DONE');
    expect(crashes).toBe(1);
    const [c] = await rows<{ scores: string; marks: string }>(
      sql`SELECT (SELECT count(*) FROM scoring.score WHERE key_set_version = ${res.body.version}) AS scores,
                 (SELECT count(*) FROM scoring.normalised_mark WHERE key_set_version = ${res.body.version}) AS marks`,
    );
    expect(Number(c!.scores)).toBe(sheets.length);
    expect(Number(c!.marks)).toBe(sheets.length);
  });

  it('keeps one score row when the same sheet.read arrives twice', async () => {
    const s = sheets[0]!;
    await publishSheet(s);
    await sleep(1500);
    const [c] = await rows<{ proj: string; scores: string }>(
      sql`SELECT (SELECT count(*) FROM scoring.sheet_proj WHERE sheet_id = ${s.sheetId}) AS proj,
                 (SELECT count(*) FROM scoring.score WHERE sheet_id = ${s.sheetId}) AS scores`,
    );
    expect(Number(c!.proj)).toBe(1);
    expect(Number(c!.scores)).toBe(1);
  });

  it('rescores only the changed shift, and marks history shows the delta', async () => {
    // shift 1 Q150: every candidate answered it wrong ('A' or 'B'); a revised key accepts any option
    const res = await publishKey('REVISED', keyItems((shift, q, item) => (shift === 1 && q === 150 ? { correct: ['A', 'B', 'C', 'D'], dropped: false } : item)));
    expect(res.status).toBe(201);
    expect((await runEnded(res.body.runId)).status).toBe('DONE');
    const chunkShifts = await rows<{ shift: number }>(sql`SELECT DISTINCT shift FROM scoring.recompute_chunk WHERE run_id = ${res.body.runId}`);
    expect(chunkShifts.map((r) => r.shift)).toEqual([1]);
    const [c] = await rows<{ n: string }>(sql`SELECT count(*) AS n FROM scoring.score WHERE key_set_version = ${res.body.version}`);
    expect(Number(c!.n)).toBe(sheets.length);

    const who = sheets[0]!.candidateId;
    const hist = await request(svc.app).get(`/candidates/${who}/marks/history`).set('Authorization', await candidate(who)).expect(200);
    expect(hist.body.versions).toHaveLength(2);
    expect(hist.body.versions[1].rawQuarters - hist.body.versions[0].rawQuarters).toBe(5);
    expect(hist.body.versions[1].normalised).toEqual(expect.any(String));
    expect(hist.body.diff).toEqual([expect.objectContaining({ qNo: 150, deltaQuarters: 5, reason: 'key_changed' })]);
  });

  it('fails a recompute whose shift has no spread (zero_sd)', async () => {
    const res = await publishKey('REVISED', keyItems((shift, _q, item) => (shift === 3 ? { ...item, dropped: true } : item)), 'drop all of shift 3');
    expect(res.status).toBe(201);
    expect(await runEnded(res.body.runId)).toMatchObject({ status: 'FAILED', reason: 'zero_sd:shift_3' });
  });

  it("refuses a candidate reading another candidate's history (403)", async () => {
    const [a, b] = [sheets[0]!.candidateId, sheets[1]!.candidateId];
    await request(svc.app).get(`/candidates/${b}/marks/history`).set('Authorization', await candidate(a)).expect(403);
  });

  it('lists recompute runs newest first for the ops page', async () => {
    const res = await request(svc.app).get('/recompute-runs').set('Authorization', await ops()).expect(200);
    expect(res.body.runs.map((r: { keySetVersion: number }) => r.keySetVersion)).toEqual([3, 2, 1]);
    expect(res.body.runs[0]).toMatchObject({ status: 'FAILED', reason: 'zero_sd:shift_3' });
  });
});

describe('sheet projection', () => {
  it('rejects a second sheet for a candidate who already has one, keeping the first', async () => {
    const first = sheets[0]!;
    const misread: SheetRead = { ...first, sheetId: `${first.sheetId}-DUP` };
    const env = makeEnvelope('sheet.read', 1, misread.sheetId, misread, realClock);
    await expect(svc.db.transaction((tx) => handlers(svc.queue)['sheet.read']!(misread, env, tx))).rejects.toThrow(/sheet_conflict/);
    const kept = await rows<{ sheet_id: string }>(sql`SELECT sheet_id FROM scoring.sheet_proj WHERE candidate_id = ${first.candidateId}`);
    expect(kept).toEqual([{ sheet_id: first.sheetId }]);
  });
});

describe('retry exhaustion', () => {
  it('marks the run FAILED with a reason when one of its jobs runs out of retries', async () => {
    const runId = '00000000-0000-4000-8000-0000000000e1';
    await svc.db.execute(sql`INSERT INTO scoring.recompute_run (run_id, key_set_version, status, created_at) VALUES (${runId}, 990001, 'RESCORING', now())`);
    await failRunOnExhausted(svc.db, { name: 'chunk', data: { runId, chunkIndex: 3 } }, new Error('s3 unavailable'));
    const [run] = await rows<{ status: string; reason: string }>(sql`SELECT status, reason FROM scoring.recompute_run WHERE run_id = ${runId}`);
    expect(run).toEqual({ status: 'FAILED', reason: 'chunk_failed_after_retries: s3 unavailable' });
  });

  it('leaves a finished run alone', async () => {
    const runId = '00000000-0000-4000-8000-0000000000e2';
    await svc.db.execute(sql`INSERT INTO scoring.recompute_run (run_id, key_set_version, status, created_at) VALUES (${runId}, 990002, 'DONE', now())`);
    await failRunOnExhausted(svc.db, { name: 'normalise', data: { runId } }, new Error('late failure'));
    const [run] = await rows<{ status: string }>(sql`SELECT status FROM scoring.recompute_run WHERE run_id = ${runId}`);
    expect(run!.status).toBe('DONE');
  });
});
