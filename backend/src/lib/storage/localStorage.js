import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const SAFE_KEY = /^[A-Za-z0-9_\-./]+$/;

export class LocalStorage {
  constructor(root) {
    this.root = path.resolve(root);
    for (const d of ['sources', 'previews', 'exports', 'assets', 'tmp']) fs.mkdirSync(path.join(this.root, d), { recursive: true });
  }

  /** Resolves a storage key to an absolute path and rejects traversal. */
  resolve(key) {
    if (typeof key !== 'string' || !SAFE_KEY.test(key) || key.includes('..')) throw new Error('Invalid storage key');
    const abs = path.resolve(this.root, key);
    if (!abs.startsWith(this.root + path.sep)) throw new Error('Invalid storage key');
    return abs;
  }

  async ensureDir(key) {
    await fsp.mkdir(path.dirname(this.resolve(key)), { recursive: true });
  }

  async moveIn(tmpPath, key) {
    await this.ensureDir(key);
    const dest = this.resolve(key);
    try {
      await fsp.rename(tmpPath, dest);
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      await fsp.copyFile(tmpPath, dest);
      await fsp.unlink(tmpPath);
    }
    return key;
  }

  async exists(key) {
    try { await fsp.access(this.resolve(key)); return true; } catch { return false; }
  }

  async stat(key) {
    return fsp.stat(this.resolve(key));
  }

  async remove(key) {
    try { await fsp.unlink(this.resolve(key)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }

  async removeDir(prefix) {
    const abs = this.resolve(prefix);
    await fsp.rm(abs, { recursive: true, force: true });
  }

  createReadStream(key, opts) {
    return fs.createReadStream(this.resolve(key), opts);
  }

  tmpPath(ext = '') {
    const safeExt = /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : '';
    return path.join(this.root, 'tmp', `${crypto.randomUUID()}${safeExt}`);
  }

  tmpDir() {
    return path.join(this.root, 'tmp');
  }
}
