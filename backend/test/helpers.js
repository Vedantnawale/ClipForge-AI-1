process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234567890';
process.env.MONGODB_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/clipforge_test';
process.env.MEDIA_DIR = process.env.TEST_MEDIA_DIR || '/tmp/clipforge-test-media';
process.env.WORKER_EMBEDDED = 'false';
process.env.LOG_LEVEL = 'silent';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import mongoose from 'mongoose';
import request from 'supertest';

export async function setupDb() {
  const { connectDb } = await import('../src/config/db.js');
  await connectDb(process.env.MONGODB_URI);
  await mongoose.connection.db.dropDatabase();
}

export async function teardownDb() {
  const { disconnectDb } = await import('../src/config/db.js');
  const { closeAllRedis } = await import('../src/config/redis.js');
  const { closeQueues } = await import('../src/queues/index.js');
  await mongoose.connection.db.dropDatabase().catch(() => {});
  await closeQueues().catch(() => {});
  await closeAllRedis().catch(() => {});
  await disconnectDb();
}

export async function makeApp() {
  const { createApp } = await import('../src/app.js');
  return createApp();
}

/** Registers a user and returns an agent that carries the auth cookie. */
export async function registerAgent(app, overrides = {}) {
  const agent = request.agent(app);
  const body = { email: `user${Date.now()}${Math.random().toString(16).slice(2)}@test.dev`, password: 'password123', displayName: 'Tester', ...overrides };
  const res = await agent.post('/api/v1/auth/register').send(body);
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, user: res.body.user, body };
}

/** Generates a small test video with a tone + colour bars (needs ffmpeg). Cached per process. */
let cachedVideo;
export function makeTestVideo({ seconds = 3, withAudio = true } = {}) {
  const key = `${seconds}-${withAudio}`;
  if (cachedVideo?.[key] && fs.existsSync(cachedVideo[key])) return cachedVideo[key];
  const out = path.join(os.tmpdir(), `clipforge-test-${key}.mp4`);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=320x240:rate=15:duration=${seconds}`];
  if (withAudio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`);
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (withAudio) args.push('-c:a', 'aac', '-shortest');
  args.push(out);
  const r = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', args, { stdio: 'pipe' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  cachedVideo = { ...(cachedVideo || {}), [key]: out };
  return out;
}
