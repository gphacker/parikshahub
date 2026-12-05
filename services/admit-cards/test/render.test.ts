import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { renderAdmitCard } from '../src/render.js';

function photo(): Buffer {
  const png = new PNG({ width: 8, height: 8 });
  png.data.fill(128);
  return PNG.sync.write(png);
}

const input = () => ({
  name: 'Asha Rao',
  applicantId: 'A0000042',
  centreCode: 'D01-03',
  districtId: 'D01',
  shift: 2 as const,
  seatNo: 117,
  photo: photo(),
  qrPayload: '01936b2e-0000-7000-8000-000000000001.c2lnbmF0dXJl',
  issuedAt: new Date('2026-11-01T09:00:00Z'),
});

describe('renderAdmitCard', () => {
  it('produces a PDF', async () => {
    const pdf = await renderAdmitCard(input());
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('is byte-for-byte deterministic for the same input', async () => {
    const [a, b] = [await renderAdmitCard(input()), await renderAdmitCard(input())];
    expect(Buffer.compare(a, b)).toBe(0);
  });
});
