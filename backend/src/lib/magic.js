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

export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.aac', '.m4a', '.ogg', '.oga', '.flac', '.opus'];

/** Extension of a timeline asset (audio or video), or null when unsupported. */
export function assetExtension(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXTENSIONS.includes(ext) || AUDIO_EXTENSIONS.includes(ext) ? ext : null;
}

export function safeExtension(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXTENSIONS.includes(ext) ? ext : null;
}
