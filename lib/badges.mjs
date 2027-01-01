// Your own badge pictures for the build screen's stand: data/badges/<maker id>.png. Read-only.
// Garage never downloads, writes, changes or deletes one, and git ignores the folder.
//
// The file name always comes from the list in lib/brands.mjs, never from the request, so a request
// can't reach any other file.

import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { MAKER_IDS } from './brands.mjs';

export const MAX_BADGE_BYTES = 2 * 1024 * 1024;
export const MAX_BADGE_SIDE = 2048;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Starts like a PNG and is a sensible size on screen. */
export function isBadgePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE) || buf.toString('latin1', 12, 16) !== 'IHDR') return false;
  const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  return w > 0 && h > 0 && w <= MAX_BADGE_SIDE && h <= MAX_BADGE_SIDE;
}

/** The badge's bytes, or null when there isn't a usable one. */
export async function readBadge(dir, id) {
  const maker = MAKER_IDS.find((m) => m === id);
  if (!dir || !maker) return null;
  const file = path.join(dir, `${maker}.png`);
  let handle;
  try {
    if (!(await fs.lstat(file)).isFile()) return null; // no links to somewhere else
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const { size } = await handle.stat();
    if (size > MAX_BADGE_BYTES) return null;
    const buf = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buf, 0, size, 0);
    return bytesRead === size && isBadgePng(buf) ? buf : null;
  } catch {
    return null; // missing, locked or unreadable: the stand shows the name instead
  } finally {
    await handle?.close();
  }
}
