import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Lightweight file-signature check for common video containers.
 * Returns the detected container or null.
 */
export const ALLOWED_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.ts', '.3gp'];
export const ALLOWED_MIME_PREFIXES = ['video/', 'application/octet-stream'];

export function sniffVideo(buf) {
  if (!buf || buf.length < 12) return null;
  const ascii = (s, e) => buf.toString('latin1', s, e);
  if (ascii(4, 8) === 'ftyp') return 'mp4'; // mp4/mov/m4v/3gp
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'matroska'; // webm/mkv
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') return 'avi';
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && (buf[3] === 0xba || buf[3] === 0xb3)) return 'mpeg';
  if (buf[0] === 0x47 && buf[188] === 0x47) return 'mpegts';
  return null;
}

export async function sniffFile(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(256);
    const { bytesRead } = await fh.read(buf, 0, 256, 0);
    return sniffVideo(buf.subarray(0, bytesRead));
  } finally {
    await fh.close();
  }
}

/**
 * Whether an MP4 is laid out badly for playing in a browser: fragmented
 * (`moof` boxes, as many downloaders write) or with its index (`moov`) after
 * the media data. A browser has to read through a fragmented file before it
 * can play or seek, which takes tens of seconds on a long video; repacking
 * the same streams with the index first fixes that without re-encoding.
 * Reads only the box headers. Returns false for anything that is not an MP4.
 */
export async function mp4NeedsRepack(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(16);
    let pos = 0, sawFtyp = false;
    for (let i = 0; i < 64 && pos + 8 <= size; i += 1) {
      const { bytesRead } = await fh.read(head, 0, 16, pos);
      if (bytesRead < 8) break;
      let len = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (len === 1 && bytesRead >= 16) len = Number(head.readBigUInt64BE(8));
      else if (len === 0) len = size - pos;
      if (i === 0 && type !== 'ftyp') return false;
      if (type === 'ftyp') sawFtyp = true;
      if (type === 'moof') return sawFtyp; // fragmented
      if (type === 'mdat') return sawFtyp; // media before the index
      if (type === 'moov') {
        // index first: fine unless fragments follow it
        const next = pos + len;
        if (next + 8 > size) return false;
        const after = await fh.read(head, 0, 8, next);
        return after.bytesRead >= 8 && head.toString('latin1', 4, 8) === 'moof';
      }
      if (len < 8) break;
      pos += len;
    }
    return false;
  } finally {
    await fh.close();
  }
}

export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.aac', '.m4a', '.ogg', '.oga', '.flac', '.opus'];

/** Extension of a timeline asset (audio or video), or null when unsupported. */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
export const isImageExtension = (ext) => IMAGE_EXTENSIONS.includes(String(ext || '').toLowerCase());

export function assetExtension(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXTENSIONS.includes(ext) || AUDIO_EXTENSIONS.includes(ext) || IMAGE_EXTENSIONS.includes(ext) ? ext : null;
}

export function safeExtension(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXTENSIONS.includes(ext) ? ext : null;
}
