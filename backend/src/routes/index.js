import { Router } from 'express';
import auth from './auth.js';
import projects from './projects.js';
import videos from './videos.js';
import clips from './clips.js';
import exportsRouter from './exports.js';
import jobs from './jobs.js';
import meta from './meta.js';
import compositions from './compositions.js';
import assets from './assets.js';
import track from './track.js';
import admin from './admin.js';

const api = Router();
api.use('/auth', auth);
api.use('/projects', projects);
api.use('/videos', videos);
api.use('/clips', clips);
api.use('/exports', exportsRouter);
api.use('/jobs', jobs);
api.use('/meta', meta);
api.use('/compositions', compositions);
api.use('/assets', assets);
api.use('/track', track);
api.use('/admin', admin);
api.get('/', (_req, res) => res.json({ name: 'ClipForge AI API', version: 'v1' }));

export default api;
