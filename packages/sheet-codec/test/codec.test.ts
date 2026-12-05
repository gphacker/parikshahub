import { describe, expect, it } from 'vitest';
import { CorruptImageError, decodeSheet, demoAnswerKey, encodeSheet, type SheetData } from '../src/index.js';

const sheet = (): SheetData => ({ sheetId: 'S2-A0000042', candidateId: 'A0000042', shift: 2, responses: 'ABCD-'.repeat(30) });

describe('sheet codec', () => {
  it('round-trips a sheet through a PNG', () => {
    const png = encodeSheet(sheet());
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(decodeSheet(png)).toEqual({ kind: 'read', data: sheet() });
  });

  it('reports an unreadable sheet', () => {
    expect(decodeSheet(encodeSheet(sheet(), { unreadable: true }))).toMatchObject({ kind: 'unreadable' });
  });

  it('throws CorruptImageError on truncated bytes', () => {
    const png = encodeSheet(sheet());
    expect(() => decodeSheet(png.subarray(0, Math.floor(png.length / 2)))).toThrow(CorruptImageError);
    expect(() => decodeSheet(Buffer.from('not a png at all'))).toThrow(CorruptImageError);
  });

  it('treats tampered marks (checksum mismatch) as unreadable, not as a read', () => {
    const png = encodeSheet(sheet());
    const at = png.indexOf('"responses":"A');
    const tampered = Buffer.from(png);
    tampered.write('"responses":"B', at, 'latin1');
    // the chunk CRC no longer matches either: fix it up so only the payload checksum can catch the change
    const result = decodeSheet(fixChunkCrcs(tampered));
    expect(result).toMatchObject({ kind: 'unreadable', reason: 'checksum_mismatch' });
  });

  it('rejects responses that are not 150 marks of A-D or blank', () => {
    expect(() => encodeSheet({ ...sheet(), responses: 'ABCX' })).toThrow();
  });

  it('has a fixed 150-question demo key per shift', () => {
    expect(demoAnswerKey(1)).toMatch(/^[ABCD]{150}$/);
    expect(demoAnswerKey(1)).toBe(demoAnswerKey(1));
    expect(demoAnswerKey(1)).not.toBe(demoAnswerKey(2));
  });
});

/** Recomputes every chunk CRC (test helper for tampering inside a chunk). */
function fixChunkCrcs(png: Buffer): Buffer {
  const out = Buffer.from(png);
  let off = 8;
  while (off + 12 <= out.length) {
    const len = out.readUInt32BE(off);
    const crc = crc32(out.subarray(off + 4, off + 8 + len));
    out.writeUInt32BE(crc, off + 8 + len);
    off += 12 + len;
  }
  return out;
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
