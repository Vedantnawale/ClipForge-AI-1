import { Server } from 'socket.io';
import { config } from './config/env.js';
import { parseCookieHeader, verifyToken } from './middleware/auth.js';
import { subscribeEvents } from './lib/events.js';
import { logger } from './lib/logger.js';

export function attachRealtime(httpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: config.CORS_ORIGIN.split(',').map((s) => s.trim()), credentials: true },
  });

  io.use((socket, next) => {
    const cookies = parseCookieHeader(socket.handshake.headers.cookie || '');
    const payload = verifyToken(cookies[config.COOKIE_NAME] || '');
    if (!payload?.sub) return next(new Error('unauthorized'));
    socket.data.userId = payload.sub;
    next();
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.data.userId}`);
    socket.emit('connected', { ok: true });
  });

  const sub = subscribeEvents(({ userId, event, data }) => {
    io.to(`user:${userId}`).emit(event, data);
  });

  logger.info('Realtime (Socket.IO) attached');
  return { io, close: async () => { await sub.quit().catch(() => {}); io.close(); } };
}
