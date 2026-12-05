import { PNG } from 'pngjs';

/**
 * OMR sheet codec. A sheet is a 600×800 grayscale PNG with the bubbles drawn on it, and the machine-read
 * marks carried in a `tEXt` chunk (`ph-omr` = JSON + '|' + crc32hex(JSON)) standing in for an OMR reader.
 */
export interface SheetData {
  sheetId: string;
  candidateId: string;
  shift: 1 | 2 | 3;
  /** 150 marks, one per question: A, B, C, D, or '-' for blank. */
  responses: string;
}

export type DecodeResult = { kind: 'read'; data: SheetData } | { kind: 'unreadable'; reason: string };

export class CorruptImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CorruptImageError';
  }
}

export const QUESTIONS = 150;
const RESPONSES = /^[ABCD-]{150}$/;
const KEYWORD = 'ph-omr';
const WIDTH = 600;
const HEIGHT = 800;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const OPTIONS = 'ABCD';
const COLUMNS = 3;
const ROWS = QUESTIONS / COLUMNS;
const TOP = 80;
const ROW_H = 14;
const COL_W = 190;
const BUBBLE = 9;
const BUBBLE_GAP = 26;
const WHITE = 255;
const INK = 40;
const OUTLINE = 150;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c >>> 0;
});

export function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

const hex8 = (n: number) => n.toString(16).padStart(8, '0');

function validSheet(d: unknown): d is SheetData {
  const s = d as SheetData;
  return (
    typeof s === 'object' && s !== null &&
    typeof s.sheetId === 'string' && s.sheetId.length > 0 &&
    typeof s.candidateId === 'string' && s.candidateId.length > 0 &&
    [1, 2, 3].includes(s.shift) &&
    typeof s.responses === 'string' && RESPONSES.test(s.responses)
  );
}

function setPixel(png: PNG, x: number, y: number, v: number): void {
  const i = (y * WIDTH + x) * 4;
  png.data[i] = v;
  png.data[i + 1] = v;
  png.data[i + 2] = v;
  png.data[i + 3] = 255;
}

function drawBubble(png: PNG, x0: number, y0: number, filled: boolean): void {
  for (let y = 0; y < BUBBLE; y++) {
    for (let x = 0; x < BUBBLE; x++) {
      const edge = x === 0 || y === 0 || x === BUBBLE - 1 || y === BUBBLE - 1;
      if (filled || edge) setPixel(png, x0 + x, y0 + y, filled ? INK : OUTLINE);
    }
  }
}

function drawSheet(responses: string): PNG {
  const png = new PNG({ width: WIDTH, height: HEIGHT });
  png.data.fill(WHITE);
  for (let q = 0; q < QUESTIONS; q++) {
    const col = Math.floor(q / ROWS);
    const row = q % ROWS;
    for (let o = 0; o < OPTIONS.length; o++) {
      drawBubble(png, 40 + col * COL_W + o * BUBBLE_GAP, TOP + row * ROW_H, responses[q] === OPTIONS[o]);
    }
  }
  return png;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Encodes a sheet. `unreadable` draws the sheet but omits the marks, as a smudged sheet would. */
export function encodeSheet(d: SheetData, opts: { unreadable?: boolean } = {}): Buffer {
  if (!validSheet(d)) throw new Error('invalid sheet: need sheetId, candidateId, shift 1-3 and 150 marks of A-D or -');
  const image = PNG.sync.write(drawSheet(d.responses), { colorType: 0, deflateLevel: 1, filterType: 0 });
  if (opts.unreadable) return image;
  const json = JSON.stringify({ sheetId: d.sheetId, candidateId: d.candidateId, shift: d.shift, responses: d.responses });
  const text = chunk('tEXt', Buffer.from(`${KEYWORD}\0${json}|${hex8(crc32(Buffer.from(json)))}`, 'latin1'));
  const ihdrEnd = SIGNATURE.length + 8 + 13 + 4;
  return Buffer.concat([image.subarray(0, ihdrEnd), text, image.subarray(ihdrEnd)]);
}

/** Walks the PNG chunk structure, checking every chunk CRC. Returns the `ph-omr` text value if present. */
function readOmrText(png: Buffer): string | undefined {
  if (png.length < SIGNATURE.length || !png.subarray(0, SIGNATURE.length).equals(SIGNATURE)) throw new CorruptImageError('not a PNG');
  let off = SIGNATURE.length;
  let text: string | undefined;
  let sawEnd = false;
  while (off < png.length) {
    if (off + 12 > png.length) throw new CorruptImageError('truncated chunk header');
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    if (off + 12 + len > png.length) throw new CorruptImageError(`truncated ${type} chunk`);
    const body = png.subarray(off + 8, off + 8 + len);
    if (crc32(png.subarray(off + 4, off + 8 + len)) !== png.readUInt32BE(off + 8 + len)) throw new CorruptImageError(`bad CRC in ${type} chunk`);
    if (type === 'tEXt') {
      const sep = body.indexOf(0);
      if (sep > 0 && body.toString('latin1', 0, sep) === KEYWORD) text = body.toString('latin1', sep + 1);
    }
    off += 12 + len;
    if (type === 'IEND') {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) throw new CorruptImageError('missing IEND');
  return text;
}

/** Decodes a sheet image. Throws CorruptImageError for bytes that are not a whole, valid PNG. */
export function decodeSheet(png: Buffer): DecodeResult {
  const text = readOmrText(png);
  try {
    PNG.sync.read(png);
  } catch (err) {
    throw new CorruptImageError(`image data unreadable: ${(err as Error).message}`);
  }
  if (text === undefined) return { kind: 'unreadable', reason: 'no_marks' };
  const bar = text.lastIndexOf('|');
  const json = bar > 0 ? text.slice(0, bar) : '';
  if (!json || text.slice(bar + 1) !== hex8(crc32(Buffer.from(json, 'latin1')))) return { kind: 'unreadable', reason: 'checksum_mismatch' };
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { kind: 'unreadable', reason: 'invalid_payload' };
  }
  return validSheet(data) ? { kind: 'read', data } : { kind: 'unreadable', reason: 'invalid_payload' };
}

/** A fixed demo answer key per shift (seeded), shared by the hub simulator and scoring's first key-set. */
export function demoAnswerKey(shift: 1 | 2 | 3): string {
  let s = (2026 * 31 + shift) >>> 0;
  let key = '';
  for (let q = 0; q < QUESTIONS; q++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    key += OPTIONS[s >>> 30];
  }
  return key;
}
