import { setupDb, teardownDb, makeApp, registerAgent, makeTestVideo } from './helpers.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

/**
 * Integration tests against a local MongoDB (clipforge_test). Redis must be
 * reachable for the analyze/export enqueue tests; they are skipped otherwise.
 */
let app;
// Evaluated at module load (top-level await) so `skip` options below see the real value.
const { pingRedis } = await import('../src/config/redis.js');
const redisOk = await pingRedis();

before(async () => {
  await setupDb();
  app = await makeApp();
});
after(async () => { await teardownDb(); });

describe('auth', () => {
  test('register -> me -> logout -> me(401)', async () => {
    const { agent, user } = await registerAgent(app);
    assert.ok(user.id && user.email);
    const me = await agent.get('/api/v1/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, user.email);
    await agent.post('/api/v1/auth/logout');
    assert.equal((await agent.get('/api/v1/auth/me')).status, 401);
  });
  test('rejects duplicate email, bad password, wrong login', async () => {
    const { body } = await registerAgent(app);
    const dup = await request(app).post('/api/v1/auth/register').send(body);
    assert.equal(dup.status, 409);
    const weak = await request(app).post('/api/v1/auth/register').send({ email: 'x@y.dev', password: 'short', displayName: 'x' });
    assert.equal(weak.status, 400);
    assert.equal(weak.body.error.code, 'VALIDATION');
    const wrong = await request(app).post('/api/v1/auth/login').send({ email: body.email, password: 'nope-nope' });
    assert.equal(wrong.status, 401);
  });
  test('unauthenticated access is blocked', async () => {
    assert.equal((await request(app).get('/api/v1/projects')).status, 401);
    assert.equal((await request(app).get('/api/v1/exports')).status, 401);
  });
  test('preferences update + password change', async () => {
    const { agent, body } = await registerAgent(app);
    const r = await agent.patch('/api/v1/auth/me').send({ displayName: 'New', preferences: { aspectRatio: '1:1', clipCount: 3 }, currentPassword: body.password, newPassword: 'another-pass-9' });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.displayName, 'New');
    assert.equal(r.body.user.preferences.aspectRatio, '1:1');
    const login = await request(app).post('/api/v1/auth/login').send({ email: body.email, password: 'another-pass-9' });
    assert.equal(login.status, 200);
  });
});

describe('projects', () => {
  test('CRUD + ownership isolation', async () => {
    const a = await registerAgent(app);
    const b = await registerAgent(app);
    const created = await a.agent.post('/api/v1/projects').send({ title: 'My talk', settings: { clipCount: 4 } });
    assert.equal(created.status, 201);
    const id = created.body.project.id;
    assert.equal(created.body.project.status, 'draft');
    assert.equal(created.body.project.settings.clipCount, 4);

    assert.equal((await a.agent.get(`/api/v1/projects/${id}`)).status, 200);
    assert.equal((await b.agent.get(`/api/v1/projects/${id}`)).status, 404, 'other user cannot see it');
    assert.equal((await b.agent.patch(`/api/v1/projects/${id}`).send({ title: 'hack' })).status, 404);
    assert.equal((await b.agent.delete(`/api/v1/projects/${id}`)).status, 404);

    const list = await a.agent.get('/api/v1/projects');
    assert.equal(list.body.total, 1);
    const upd = await a.agent.patch(`/api/v1/projects/${id}`).send({ title: 'Renamed', settings: { targetDuration: 30, minDuration: 15, maxDuration: 50 } });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.project.title, 'Renamed');
    const bad = await a.agent.patch(`/api/v1/projects/${id}`).send({ settings: { minDuration: 100 } });
    assert.equal(bad.status, 400);
    assert.equal((await a.agent.get('/api/v1/projects/not-an-id')).status, 400);
    assert.equal((await a.agent.delete(`/api/v1/projects/${id}`)).status, 200);
    assert.equal((await a.agent.get(`/api/v1/projects/${id}`)).status, 404);
  });

  test('analyze without a source is rejected; progress endpoint works', async () => {
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Empty' });
    const r = await agent.post(`/api/v1/projects/${project.id}/analyze`).send({});
    assert.equal(r.status, 409);
    const p = await agent.get(`/api/v1/projects/${project.id}/progress`);
    assert.equal(p.status, 200);
    assert.equal(p.body.activeJob, null);
  });
});

describe('uploads', () => {
  test('rejects wrong extension and non-video content', async () => {
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'U' });
    const bad = await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', Buffer.from('hello'), { filename: 'x.txt', contentType: 'text/plain' });
    assert.equal(bad.status, 400);
    const fake = await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', Buffer.from('this is not really a video file at all'), { filename: 'x.mp4', contentType: 'video/mp4' });
    assert.equal(fake.status, 422);
    assert.match(fake.body.error.message, /signature|supported video/i);
  });

  test('accepts a real video, probes it and serves source/thumbnail', async () => {
    const { agent } = await registerAgent(app);
    const other = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Real' });
    const file = makeTestVideo({ seconds: 3 });
    const up = await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', file);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const src = up.body.project.source;
    assert.equal(up.body.project.status, 'ready');
    assert.ok(src.duration > 2.5 && src.duration < 3.6);
    assert.equal(src.width, 320);
    assert.equal(src.hasAudio, true);
    const stream = await agent.get(`/api/v1/projects/${project.id}/source`).set('Range', 'bytes=0-99');
    assert.equal(stream.status, 206);
    assert.equal((await other.agent.get(`/api/v1/projects/${project.id}/source`)).status, 404);
    const status = await agent.get(`/api/v1/videos/${project.id}/status`);
    assert.equal(status.body.status, 'ready');
    // wrong-project upload by a different user
    const hijack = await other.agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', file);
    assert.equal(hijack.status, 404);
  });

  test('rejects a video without an audio track', async () => {
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Silent' });
    const up = await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', makeTestVideo({ seconds: 2, withAudio: false }));
    assert.equal(up.status, 422);
    assert.match(up.body.error.message, /no audio/i);
  });
});

describe('url import', () => {
  test('blocks private hosts and platform pages', async () => {
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'URL' });
    const priv = await agent.post('/api/v1/videos/import-url').send({ projectId: project.id, url: 'http://127.0.0.1:8080/a.mp4' });
    assert.equal(priv.status, 400);
    const yt = await agent.post('/api/v1/videos/import-url').send({ projectId: project.id, url: 'https://www.youtube.com/watch?v=abc' });
    assert.equal(yt.status, 409);
    assert.match(yt.body.error.message, /Platform links are not supported/);
  });
});

describe('clips and exports (manual clip)', () => {
  test('manual clip creation validates ranges; clip PATCH persists editor settings; export is snapshotted', { skip: !redisOk && 'Redis not reachable' }, async () => {
    const { agent } = await registerAgent(app);
    const other = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Clips' });
    await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', makeTestVideo({ seconds: 3 }));

    const bad = await agent.post(`/api/v1/projects/${project.id}/clips`).send({ start: 1, end: 10 });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /exceeds source duration/);

    const ok = await agent.post(`/api/v1/projects/${project.id}/clips`).send({ start: 0.5, end: 2.5, title: 'Hand-picked' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const clip = ok.body.clip;
    assert.equal(clip.origin, 'manual');
    assert.equal(clip.preview.status, 'queued');

    assert.equal((await other.agent.get(`/api/v1/clips/${clip.id}`)).status, 404);
    const patched = await agent.patch(`/api/v1/clips/${clip.id}`).send({ editor: { aspectRatio: '1:1', captionStyle: { position: 'top', fontSize: 50 }, volume: 0.7 }, captions: [{ start: 0.5, end: 1.5, text: 'Namaste' }] });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.clip.editor.aspectRatio, '1:1');
    assert.equal(patched.body.clip.editor.captionStyle.position, 'top');
    assert.equal(patched.body.clip.editor.captionStyle.fontSize, 50);
    assert.equal(patched.body.clip.editor.volume, 0.7);
    assert.equal(patched.body.clip.captions[0].text, 'Namaste');
    const badRange = await agent.patch(`/api/v1/clips/${clip.id}`).send({ end: 99 });
    assert.equal(badRange.status, 400);

    const srt = await agent.get(`/api/v1/clips/${clip.id}/captions.srt`);
    assert.match(srt.text, /Namaste/);

    const exp = await agent.post(`/api/v1/clips/${clip.id}/export`).send({});
    assert.equal(exp.status, 202, JSON.stringify(exp.body));
    assert.equal(exp.body.export.status, 'queued');
    assert.equal(exp.body.export.settings.editor.aspectRatio, '1:1');
    const dupe = await agent.post(`/api/v1/clips/${clip.id}/export`).send({});
    assert.equal(dupe.status, 409, 'duplicate in-flight export is rejected');

    const st = await agent.get(`/api/v1/exports/${exp.body.export.id}/status`);
    assert.equal(st.status, 200);
    assert.equal((await other.agent.get(`/api/v1/exports/${exp.body.export.id}/status`)).status, 404);
    const dl = await agent.get(`/api/v1/exports/${exp.body.export.id}/download`);
    assert.equal(dl.status, 409, 'cannot download before completion');

    const list = await agent.get('/api/v1/exports');
    assert.equal(list.body.total, 1);
    const cancel = await agent.post(`/api/v1/exports/${exp.body.export.id}/cancel`);
    assert.equal(cancel.status, 200);

    const jobs = await agent.get('/api/v1/jobs');
    assert.ok(jobs.body.jobs.length >= 2);
    assert.equal(jobs.body.jobs[0].projectTitle, 'Clips');
  });

  test('analyze enqueues a job and double-submits are rejected', { skip: !redisOk && 'Redis not reachable' }, async () => {
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Dup' });
    await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', makeTestVideo({ seconds: 3 }));
    const first = await agent.post(`/api/v1/projects/${project.id}/analyze`).send({ settings: { clipCount: 2 } });
    assert.equal(first.status, 202, JSON.stringify(first.body));
    assert.equal(first.body.job.status, 'queued');
    assert.equal(first.body.project.status, 'processing');
    const second = await agent.post(`/api/v1/projects/${project.id}/analyze`).send({});
    assert.equal(second.status, 409);
    const cancel = await agent.post(`/api/v1/projects/${project.id}/cancel`);
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.job.cancelRequested, true);
    const del = await agent.delete(`/api/v1/projects/${project.id}`);
    assert.equal(del.status, 409, 'cannot delete while a job is active');
  });
});

describe('timelines', () => {
  let app;
  before(async () => { await setupDb(); app = await makeApp(); });
  after(teardownDb);

  test('composition CRUD: assets, partial PATCH keeps references, aspect-only PATCH, preview/export queue, ownership', { skip: !redisOk && 'Redis not reachable' }, async () => {
    const { agent } = await registerAgent(app);
    const other = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Timeline' });
    await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', makeTestVideo({ seconds: 4 }));
    const clipRes = await agent.post(`/api/v1/projects/${project.id}/clips`).send({ start: 0.2, end: 3.2, title: 'A' });
    assert.equal(clipRes.status, 201, JSON.stringify(clipRes.body));
    const clip = clipRes.body.clip;

    const asset = await agent.post('/api/v1/assets').field('projectId', project.id).attach('file', makeTestVideo({ seconds: 3 }));
    assert.equal(asset.status, 201, JSON.stringify(asset.body));
    assert.equal(asset.body.asset.kind, 'video');
    assert.ok(asset.body.asset.hasAudio);
    const assetId = asset.body.asset.id;

    const created = await agent.post('/api/v1/compositions').send({ projectId: project.id, clipIds: [clip.id] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const comp = created.body.composition;
    assert.equal(comp.video.length, 1);
    assert.equal(comp.video[0].kind, 'clip');
    assert.deepEqual([comp.video[0].overlays, comp.video[0].music, comp.video[0].sfx], [[], [], []], 'a clip starts with no overlays, music or sfx');
    assert.deepEqual(comp.audio, [], 'no separate audio tracks any more');

    // the same asset used twice (video item + overlay on the first clip) plus music on the first clip from its audio
    const full = await agent.patch(`/api/v1/compositions/${comp.id}`).send({
      video: [
        { ...comp.video[0], overlays: [{ id: 'ov', asset: assetId, at: 0.5, in: 0, out: 1, box: { x: 0.5, y: 0.1, w: 0.4, h: 0.3 } }], music: [{ id: 'm', asset: assetId, at: 0, in: 0, out: 2.5, volume: 0.4, fadeOut: 1 }] },
        { id: 'ins', kind: 'asset', asset: assetId, in: 0, out: 2, layout: 'fit' },
      ],
      transitions: [{ afterItemId: comp.video[0].id, type: 'zoom', duration: 0.5 }],
    });
    assert.equal(full.status, 200, JSON.stringify(full.body));
    assert.equal(full.body.composition.version, 2);
    assert.equal(full.body.summary.items, 2);
    assert.equal(full.body.summary.overlays, 1);
    assert.equal(full.body.summary.audioItems, 1);
    assert.equal(full.body.summary.duration, 4.5, '3 + 2 − 0.5 s overlap');
    const dupSub = await agent.patch(`/api/v1/compositions/${comp.id}`).send({ video: [{ ...full.body.composition.video[0], sfx: [{ id: 'ov', asset: assetId, in: 0, out: 1 }] }] });
    assert.equal(dupSub.status, 400, 'attachment ids must be unique inside a clip');

    // a partial PATCH must not trip the reference check on the stored (ObjectId) references
    const aspect = await agent.patch(`/api/v1/compositions/${comp.id}`).send({ aspectRatio: '16:9', resolution: '480p' });
    assert.equal(aspect.status, 200, JSON.stringify(aspect.body));
    assert.equal(aspect.body.composition.aspectRatio, '16:9');
    assert.equal(aspect.body.composition.video[0].overlays.length, 1, 'per-clip overlays kept');
    assert.equal(aspect.body.composition.video[0].music.length, 1, 'per-clip music kept');
    assert.equal(aspect.body.composition.version, 3);

    const foreign = await agent.patch(`/api/v1/compositions/${comp.id}`).send({ video: [{ id: 'x', kind: 'clip', clip: '6b2124ca2b2ddbb030e32fe3', in: 0, out: 1 }] });
    assert.equal(foreign.status, 400);
    const badTr = await agent.patch(`/api/v1/compositions/${comp.id}`).send({ transitions: [{ afterItemId: 'nope', type: 'fade', duration: 1 }] });
    assert.equal(badTr.status, 400);

    const inUse = await agent.delete(`/api/v1/assets/${assetId}`);
    assert.equal(inUse.status, 409, 'asset used by a timeline cannot be deleted');

    const preview = await agent.post(`/api/v1/compositions/${comp.id}/preview`);
    assert.equal(preview.status, 202, JSON.stringify(preview.body));
    assert.equal(preview.body.composition.preview.status, 'queued');
    const exp = await agent.post(`/api/v1/compositions/${comp.id}/export`);
    assert.equal(exp.status, 202, JSON.stringify(exp.body));
    assert.equal(exp.body.export.composition, comp.id);
    assert.equal(exp.body.export.settings.editor.aspectRatio, '16:9');
    const dupe = await agent.post(`/api/v1/compositions/${comp.id}/export`);
    assert.equal(dupe.status, 409);

    assert.equal((await other.agent.get(`/api/v1/compositions/${comp.id}`)).status, 404);
    assert.equal((await other.agent.get(`/api/v1/assets/${assetId}/stream`)).status, 404);
    const list = await agent.get(`/api/v1/compositions?projectId=${project.id}`);
    assert.equal(list.body.compositions.length, 1);
    assert.equal(list.body.compositions[0].summary.transitions, 1);
  });
});

describe('clip timelines', () => {
  let app;
  before(async () => { await setupDb(); app = await makeApp(); });
  after(teardownDb);

  test('a clip gets its own timeline on demand; it follows the clip range and settings; extended exports carry the clip', { skip: !redisOk && 'Redis not reachable' }, async () => {
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Clip timeline' });
    await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', makeTestVideo({ seconds: 4 }));
    const clip = (await agent.post(`/api/v1/projects/${project.id}/clips`).send({ start: 0.2, end: 3.2, title: 'A' })).body.clip;
    assert.equal((await agent.get(`/api/v1/clips/${clip.id}`)).body.composition, null);

    const made = await agent.post('/api/v1/compositions').send({ projectId: project.id, clipId: clip.id });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const comp = made.body.composition;
    assert.equal(comp.clip, clip.id);
    assert.equal(comp.video.length, 1);
    assert.equal(comp.video[0].in, 0.2);
    const again = await agent.post('/api/v1/compositions').send({ projectId: project.id, clipId: clip.id });
    assert.equal(again.status, 200, 'second call returns the same timeline');
    assert.equal(again.body.composition.id, comp.id);
    const list = await agent.get(`/api/v1/compositions?projectId=${project.id}`);
    assert.equal(list.body.compositions.length, 0, 'clip timelines are not project timelines');

    const got = await agent.get(`/api/v1/clips/${clip.id}`);
    assert.equal(got.body.composition.id, comp.id);
    // a clip's own timeline starts with the progress bar on, which the timeline renderer draws
    assert.equal(got.body.composition.extended, true);
    assert.equal(got.body.composition.progressBar.enabled, true);

    // clip range + output settings flow into the timeline
    const patched = await agent.patch(`/api/v1/clips/${clip.id}`).send({ start: 0.5, end: 3.0, editor: { aspectRatio: '1:1', resolution: '480p' } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.composition.video[0].in, 0.5);
    assert.equal(patched.body.composition.video[0].out, 3.0);
    assert.equal(patched.body.composition.aspectRatio, '1:1');
    assert.equal(patched.body.composition.resolution, '480p');
    assert.equal(patched.body.composition.version, 2);

    const ext = await agent.patch(`/api/v1/compositions/${comp.id}`).send({ fadeOut: 1 });
    assert.equal(ext.status, 200, JSON.stringify(ext.body));
    assert.equal((await agent.get(`/api/v1/clips/${clip.id}`)).body.composition.extended, true);

    const exp = await agent.post(`/api/v1/compositions/${comp.id}/export`);
    assert.equal(exp.status, 202, JSON.stringify(exp.body));
    assert.equal(exp.body.export.clip, clip.id, 'timeline export is listed under the clip');
    assert.equal(exp.body.export.composition, comp.id);
    const clipExports = await agent.get(`/api/v1/clips/${clip.id}/exports`);
    assert.equal(clipExports.body.exports.length, 1);

    await agent.post(`/api/v1/exports/${exp.body.export.id}/cancel`);
    const del = await agent.delete(`/api/v1/clips/${clip.id}`);
    assert.equal(del.status, 200);
    assert.equal((await agent.get(`/api/v1/compositions/${comp.id}`)).status, 404, 'timeline deleted with the clip');
  });
});

describe('reel themes', () => {
  let app;
  before(async () => { await setupDb(); app = await makeApp(); });
  after(teardownDb);

  test('a theme and a caption design are saved on the clip, follow to its timeline, and render settings carry them', { skip: !redisOk && 'Redis not reachable' }, async () => {
    const { THEMES, applyTheme } = await import('../../shared/themes/index.js');
    const { agent } = await registerAgent(app);
    const { body: { project } } = await agent.post('/api/v1/projects').send({ title: 'Themes' });
    await agent.post('/api/v1/videos/upload').field('projectId', project.id).attach('video', makeTestVideo({ seconds: 4 }));
    const clip = (await agent.post(`/api/v1/projects/${project.id}/clips`).send({ start: 0.2, end: 3.2, title: 'A' })).body.clip;
    const comp = (await agent.post('/api/v1/compositions').send({ projectId: project.id, clipId: clip.id })).body.composition;
    const captions = [{ start: 0.5, end: 2.5, text: 'hello themed world' }];

    // every built-in theme is accepted exactly as the editor sends it (cleared fields are sent as null)
    for (const theme of THEMES) {
      const a = applyTheme(theme);
      const r = await agent.patch(`/api/v1/clips/${clip.id}`).send({ captions, editor: { captionStyle: a.captionStyle, theme: a.theme } });
      assert.equal(r.status, 200, `${theme.id}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.clip.editor.theme.id, theme.id);
      assert.equal(r.body.clip.editor.captionStyle.animation, theme.caption.animation);
      assert.equal(r.body.clip.captions[0].text, 'hello themed world', 'caption text is untouched');
    }
    const last = THEMES[THEMES.length - 1];
    const synced = (await agent.get(`/api/v1/compositions/${comp.id}`)).body.composition;
    assert.equal(synced.theme.id, last.id, 'the clip timeline follows the clip theme');
    assert.equal(synced.captionStyle.font, last.caption.font);

    // switching back to a classic look clears the design fields; taking the theme off stores null
    const { replaceStyle } = await import('../../shared/captions/presets.js');
    const plain = await agent.patch(`/api/v1/clips/${clip.id}`).send({ editor: { captionStyle: replaceStyle({ animation: 'karaoke', fontSize: 56 }), theme: null } });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(plain.body.clip.editor.theme, null);
    assert.ok(plain.body.clip.editor.captionStyle.letterSpacing == null && plain.body.clip.editor.captionStyle.font == null);
    assert.equal((await agent.get(`/api/v1/compositions/${comp.id}`)).body.composition.theme, null);

    // bad values are refused
    assert.equal((await agent.patch(`/api/v1/clips/${clip.id}`).send({ editor: { theme: { id: 'x', effects: { grade: 'nope' } } } })).status, 400);
    assert.equal((await agent.patch(`/api/v1/clips/${clip.id}`).send({ editor: { theme: { id: 'x', effects: { grain: 3 } } } })).status, 400);
    assert.equal((await agent.patch(`/api/v1/clips/${clip.id}`).send({ editor: { captionStyle: { enter: 'teleport' } } })).status, 400);
  });

  test('my themes: saved per user, listed, renamed, deleted, never visible to someone else', async () => {
    const { getTheme, applyTheme } = await import('../../shared/themes/index.js');
    const { pickStyle } = await import('../../shared/captions/presets.js');
    const { agent } = await registerAgent(app);
    const other = await registerAgent(app);
    const a = applyTheme(getTheme('neon-cyberpunk'));
    const { id: _id, name: _name, ...settings } = a.theme;
    assert.equal((await request(app).get('/api/v1/themes')).status, 401);
    const made = await agent.post('/api/v1/themes').send({ name: 'My neon', caption: pickStyle(a.captionStyle), theme: settings });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.body.theme.id, /^custom:[0-9a-f]{24}$/);
    assert.equal(made.body.theme.theme.effects.grade, 'neon');
    assert.equal(made.body.theme.caption.font, 'Audiowide');
    assert.equal((await agent.get('/api/v1/themes')).body.themes.length, 1);
    assert.equal((await other.agent.get('/api/v1/themes')).body.themes.length, 0);
    const key = made.body.theme.key;
    assert.equal((await other.agent.patch(`/api/v1/themes/${key}`).send({ name: 'stolen' })).status, 404);
    assert.equal((await agent.patch(`/api/v1/themes/${key}`).send({ name: 'Neon night' })).body.theme.name, 'Neon night');
    assert.equal((await agent.post('/api/v1/themes').send({ name: '', caption: {}, theme: {} })).status, 400);
    assert.equal((await other.agent.delete(`/api/v1/themes/${key}`)).status, 404);
    assert.equal((await agent.delete(`/api/v1/themes/${key}`)).status, 204);
    assert.equal((await agent.get('/api/v1/themes')).body.themes.length, 0);
  });

  test('bundled fonts are served to the editor; nothing else is', async () => {
    const c = await request(app).get('/api/v1/meta/capabilities');
    assert.ok(c.body.bundledFonts.includes('Poppins') && c.body.fonts.includes('Anton'));
    assert.ok(c.body.captionAnimations.some((x) => x.id === 'kinetic'));
    const font = await request(app).get('/api/v1/meta/fonts/Anton-Regular.ttf');
    assert.equal(font.status, 200);
    assert.ok(Number(font.headers['content-length']) > 10000);
    assert.equal((await request(app).get('/api/v1/meta/fonts/README.md')).status, 404);
    assert.equal((await request(app).get('/api/v1/meta/fonts/..%2F..%2Fpackage.json')).status, 404);
  });
});

describe('meta', () => {
  test('health and capabilities respond', async () => {
    const h = await request(app).get('/api/v1/meta/health');
    assert.ok([200, 503].includes(h.status));
    assert.ok(h.body.services.ffmpeg);
    const c = await request(app).get('/api/v1/meta/capabilities');
    assert.equal(c.status, 200);
    assert.ok(c.body.aspectRatios.includes('9:16'));
  });
  test('unknown route returns a consistent error shape', async () => {
    const r = await request(app).get('/api/v1/nope');
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, 'NOT_FOUND');
  });
});
