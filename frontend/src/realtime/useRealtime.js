import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { useDispatch, useSelector } from 'react-redux';
import { jobUpdated, projectUpdated, projectDeleted, exportUpdated } from '../store/projectsSlice.js';
import { setSocketConnected } from '../store/uiSlice.js';

let socket;
const listeners = new Set();

export function getSocket() {
  return socket;
}

/** Subscribe to a realtime event from any component. Returns an unsubscribe fn. */
export function onRealtime(event, handler) {
  const entry = { event, handler };
  listeners.add(entry);
  return () => listeners.delete(entry);
}

/** Mounted once in the authenticated shell; keeps the socket alive while logged in. */
export function useRealtimeConnection() {
  const user = useSelector((s) => s.auth.user);
  const dispatch = useDispatch();
  const started = useRef(false);

  useEffect(() => {
    if (!user) {
      if (socket) { socket.disconnect(); socket = undefined; started.current = false; dispatch(setSocketConnected(false)); }
      return undefined;
    }
    if (started.current) return undefined;
    started.current = true;
    socket = io('/', { path: '/socket.io', withCredentials: true, transports: ['websocket', 'polling'] });
    socket.on('connect', () => dispatch(setSocketConnected(true)));
    socket.on('disconnect', () => dispatch(setSocketConnected(false)));
    socket.on('job:update', (job) => dispatch(jobUpdated(job)));
    socket.on('project:update', (p) => dispatch(projectUpdated(p)));
    socket.on('project:deleted', (p) => dispatch(projectDeleted(p)));
    socket.on('export:update', (e) => dispatch(exportUpdated(e)));
    socket.onAny((event, data) => { for (const l of listeners) if (l.event === event) l.handler(data); });
    return undefined;
  }, [user, dispatch]);
}

/** Hook: run `handler` for every `event` while mounted. */
export function useRealtimeEvent(event, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => onRealtime(event, (data) => ref.current(data)), [event]);
}
