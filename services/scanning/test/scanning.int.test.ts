import { createHash } from 'node:crypto';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signToken } from '@ph/shared';
import { encodeSheet } from '@ph/sheet-codec';
import { start, type Started } from '../src/app.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const RUN = Date.now().toString(36);

let svc: Started;

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('condition not reached');
}

const rows = async <T>(q: ReturnType<typeof sql>) => (await svc.db.execute(q)).rows as T[];
const hub = async (id = 'HUB01') => `Bearer ${await signToken({ sub: id, role: 'hub' })}`;

function sheet(n: number, opts: { responses?: string } = {}) {
  const candidateId = `T${RUN}${n}`;
  const sheetId = `S1-${candidateId}`;
  const png = encodeSheet({ sheetId, candidateId, shift: 1, responses: opts.responses ?? 'A'.repeat(150) });
  return { sheetId, candidateId, png, sha256: sha(png) };
}

async function openBatch(batchId: string, sheets: Array<{ sheetId: string; sha256: string }>, hubId = 'HUB01') {
  return request(svc.app)
    .post('/batches')
    .set('Authorization', await hub(hubId))
    .send({ batchId, manifest: sheets.map(({ sheetId, sha256 }) => ({ sheetId, sha256 })) });
}

async function put(batchId: string, sheetId: string, png: Buffer, hubId = 'HUB01') {
  return request(svc.app).put(`/batches/${batchId}/sheets/${sheetId}`).set('Authorization', await hub(hubId)).set('Content-Type', 'image/png').send(png);
}

const status = async (sheetId: string) => (await rows<{ status: string }>(sql`SELECT status FROM scanning.sheet WHERE sheet_id = ${sheetId}`))[0]?.status;

beforeAll(async () => {
  svc = await start({ listen: false, worker: {}, reconcileIntervalMs: 500 });
  await svc.queue.obliterate({ force: true });
});
afterAll(async () => svc.stop());

describe('batch manifests', () => {
  it('creates a batch (201), accepts the identical manifest again (200), refuses a different one (409)', async () => {
    const batchId = `B-${RUN}-m`;
    const a = [sheet(1), sheet(2)];
    expect((await openBatch(batchId, a)).status).toBe(201);
    expect((await openBatch(batchId, a)).status).toBe(200);
    expect((await openBatch(batchId, [a[0]!, sheet(3)])).status).toBe(409);
  });
});

describe('sheet uploads', () => {
  const batchId = `B-${RUN}-u`;
  const [s1, s2, s3] = [sheet(11), sheet(12), sheet(13)];

  beforeAll(async () => {
    expect((await openBatch(batchId, [s1!, s2!, s3!])).status).toBe(201);
  });

  it('stores a new sheet (201) and reads it', async () => {
    expect((await put(batchId, s1!.sheetId, s1!.png)).status).toBe(201);
    await until(async () => (await status(s1!.sheetId)) === 'READ');
    const [ev] = await rows<{ n: string }>(sql`SELECT count(*) AS n FROM scanning.outbox WHERE envelope->>'type' = 'sheet.read' AND envelope->'payload'->>'sheetId' = ${s1!.sheetId}`);
    expect(Number(ev!.n)).toBe(1);
  });

  it('answers a re-sent identical sheet with 200 and records DUPLICATE_SAME', async () => {
    const res = await put(batchId, s1!.sheetId, s1!.png, 'HUB02');
    expect(res.status).toBe(200);
    const obs = await rows<{ outcome: string; hub_id: string }>(sql`SELECT outcome, hub_id FROM scanning.upload_observation WHERE sheet_id = ${s1!.sheetId} ORDER BY id`);
    expect(obs.map((o) => o.outcome)).toEqual(['STORED', 'DUPLICATE_SAME']);
    expect(obs[1]!.hub_id).toBe('HUB02');
  });

  it('refuses bytes that do not match the manifest (422) and stores nothing', async () => {
    const other = sheet(12, { responses: 'B'.repeat(150) });
    expect((await put(batchId, s2!.sheetId, other.png)).status).toBe(422);
    expect(await status(s2!.sheetId)).toBeUndefined();
  });

  it('answers 404 for a sheet that is not in the manifest', async () => {
    const stray = sheet(99);
    expect((await put(batchId, stray.sheetId, stray.png)).status).toBe(404);
  });

  it('flags a different image for an already stored sheet (409) and keeps the original', async () => {
    const otherBatch = `B-${RUN}-d`;
    const changed = { ...s1!, png: sheet(11, { responses: 'C'.repeat(150) }).png };
    const changedSha = sha(changed.png);
    expect((await openBatch(otherBatch, [{ sheetId: s1!.sheetId, sha256: changedSha }], 'HUB02')).status).toBe(201);
    expect((await put(otherBatch, s1!.sheetId, changed.png, 'HUB02')).status).toBe(409);
    const [stored] = await rows<{ sha256: string }>(sql`SELECT sha256 FROM scanning.sheet WHERE sheet_id = ${s1!.sheetId}`);
    expect(stored!.sha256).toBe(s1!.sha256);
    const [ev] = await rows<{ n: string }>(sql`SELECT count(*) AS n FROM scanning.outbox WHERE envelope->>'type' = 'sheet.duplicate_detected' AND envelope->'payload'->>'sheetId' = ${s1!.sheetId}`);
    expect(Number(ev!.n)).toBe(1);
  });

  it('marks a corrupt image CORRUPT without blocking the sheet after it', async () => {
    const corruptBatch = `B-${RUN}-c`;
    const bad = sheet(21);
    const badPng = bad.png.subarray(0, 300);
    const good = sheet(22);
    expect((await openBatch(corruptBatch, [{ sheetId: bad.sheetId, sha256: sha(badPng) }, good])).status).toBe(201);
    expect((await put(corruptBatch, bad.sheetId, badPng)).status).toBe(201);
    expect((await put(corruptBatch, good.sheetId, good.png)).status).toBe(201);
    await until(async () => (await status(good.sheetId)) === 'READ');
    await until(async () => (await status(bad.sheetId)) === 'CORRUPT');
    const batch = await request(svc.app).get(`/batches/${corruptBatch}`).set('Authorization', await hub()).expect(200);
    expect(batch.body).toMatchObject({ status: 'COMPLETE', received: 2, missing: [] });
  });

  it('reports what a batch is still missing', async () => {
    const res = await request(svc.app).get(`/batches/${batchId}`).set('Authorization', await hub()).expect(200);
    expect(res.body).toMatchObject({ status: 'OPEN', received: 1 });
    expect([...res.body.missing].sort()).toEqual([s2!.sheetId, s3!.sheetId].sort());
  });
});
