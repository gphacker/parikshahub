import { PNG } from 'pngjs';
import { createHash } from 'node:crypto';

export const PHOTO_BUCKET = 'photos';
export const SHARED_PLACEHOLDER_KEY = 'placeholder/1.png';

/** Deterministic 64×64 placeholder "photo": a colour block derived from the seed. Demo data only. */
export function placeholderPhoto(seed: string): Buffer {
  const [r, g, b] = createHash('sha256').update(seed).digest();
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < 64 * 64; i++) {
    png.data[i * 4] = r!;
    png.data[i * 4 + 1] = g!;
    png.data[i * 4 + 2] = b!;
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
}
