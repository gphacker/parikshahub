import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { Express } from 'express';
import { z } from 'zod';
import { getObject, guard, HttpError, type Db } from '@ph/shared';
import { admitCard, generationRun, seatProj } from './db/schema.js';
import { verifyQrToken } from './qr.js';
import { CARD_BUCKET } from './worker.js';

const isUuid = (s: string) => z.string().uuid().safeParse(s).success;

async function currentCard(db: Db, applicantId: string) {
  const [card] = await db
    .select()
    .from(admitCard)
    .where(and(eq(admitCard.applicantId, applicantId), ne(admitCard.status, 'INVALIDATED')))
    .orderBy(desc(admitCard.allocationVersion), desc(admitCard.photoVersion))
    .limit(1);
  return card;
}

export function registerRoutes(app: Express, { db }: { db: Db }) {
  /** Public: anyone scanning a card learns only whether it is valid and where it is valid — never who holds it. */
  app.get('/verify/:token', guard.public, async (req, res) => {
    const cardId = verifyQrToken(String(req.params.token));
    if (!cardId || !isUuid(cardId)) return void res.json({ valid: false, status: 'UNKNOWN' });
    const [card] = await db.select().from(admitCard).where(eq(admitCard.cardId, cardId));
    if (!card) return void res.json({ valid: false, status: 'UNKNOWN' });
    if (card.status !== 'GENERATED') return void res.json({ valid: false, status: card.status });
    const [seat] = await db
      .select({ centreCode: seatProj.centreCode, shift: seatProj.shift })
      .from(seatProj)
      .where(and(eq(seatProj.allocationVersion, card.allocationVersion), eq(seatProj.applicantId, card.applicantId)));
    res.json({ valid: true, status: card.status, centreCode: seat?.centreCode, shift: seat?.shift });
  });

  app.get('/candidates/:applicantId/admit-card', guard.ownCandidate('applicantId'), async (req, res) => {
    const applicantId = String(req.params.applicantId);
    const card = await currentCard(db, applicantId);
    if (!card) throw new HttpError(404, 'no_admit_card');
    res.json({
      status: card.status,
      allocationVersion: card.allocationVersion,
      ...(card.status === 'GENERATED' ? { downloadUrl: `/candidates/${applicantId}/admit-card.pdf` } : {}),
    });
  });

  /** Streams the PDF through the service: object-store URLs are internal (ledger ruling, Task 4). */
  app.get('/candidates/:applicantId/admit-card.pdf', guard.ownCandidate('applicantId'), async (req, res) => {
    const card = await currentCard(db, String(req.params.applicantId));
    if (!card || card.status !== 'GENERATED' || !card.objectKey) throw new HttpError(404, 'no_admit_card');
    const pdf = await getObject(CARD_BUCKET, card.objectKey);
    res.type('application/pdf').setHeader('content-disposition', `inline; filename="admit-card-${card.applicantId}.pdf"`);
    res.send(pdf);
  });

  app.get('/runs/:allocationVersion', guard.role('board-admin', 'ops'), async (req, res) => {
    const version = z.coerce.number().int().positive().safeParse(req.params.allocationVersion);
    if (!version.success) throw new HttpError(404, 'not_found');
    const [run] = await db.select().from(generationRun).where(eq(generationRun.allocationVersion, version.data));
    if (!run) throw new HttpError(404, 'not_found');
    const counts = (
      await db.execute<{ status: string; n: string }>(
        sql`SELECT status, count(*) AS n FROM admitcards.admit_card WHERE allocation_version = ${version.data} GROUP BY status`,
      )
    ).rows;
    const cards = Object.fromEntries(['PENDING', 'GENERATED', 'INVALIDATED'].map((s) => [s, Number(counts.find((c) => c.status === s)?.n ?? 0)]));
    res.json({ allocationVersion: run.allocationVersion, status: run.status, expected: run.expected, cards });
  });
}
