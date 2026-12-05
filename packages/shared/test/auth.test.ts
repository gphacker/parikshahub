import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { guard, signToken, verifyToken } from '@ph/shared';

const app = express();
app.use(guard.authenticate);
app.get('/x/:id', guard.ownCandidate('id'), (_req, res) => void res.json({ ok: true }));
app.get('/ops', guard.role('ops'), (_req, res) => void res.json({ ok: true }));

describe('tokens', () => {
  it('round-trips subject and role', async () => {
    const token = await signToken({ sub: 'A1', role: 'candidate' });
    expect(await verifyToken(token)).toMatchObject({ sub: 'A1', role: 'candidate' });
  });

  it('rejects an expired token', async () => {
    const token = await signToken({ sub: 'A1', role: 'candidate' }, -10);
    await expect(verifyToken(token)).rejects.toThrow();
  });
});

describe('guards', () => {
  it('lets a candidate read their own resource', async () => {
    const token = await signToken({ sub: 'A1', role: 'candidate' });
    await request(app).get('/x/A1').set('Authorization', `Bearer ${token}`).expect(200);
  });

  it("forbids a candidate from reading another candidate's resource", async () => {
    const token = await signToken({ sub: 'A1', role: 'candidate' });
    const res = await request(app).get('/x/A2').set('Authorization', `Bearer ${token}`).expect(403);
    expect(res.body).toEqual({ error: 'forbidden' });
  });

  it('lets a board admin read any candidate resource', async () => {
    const token = await signToken({ sub: 'admin', role: 'board-admin' });
    await request(app).get('/x/A2').set('Authorization', `Bearer ${token}`).expect(200);
  });

  it('requires a token for role-guarded routes', async () => {
    await request(app).get('/ops').expect(401);
  });

  it('rejects the wrong role', async () => {
    const token = await signToken({ sub: 'A1', role: 'candidate' });
    await request(app).get('/ops').set('Authorization', `Bearer ${token}`).expect(403);
  });
});
