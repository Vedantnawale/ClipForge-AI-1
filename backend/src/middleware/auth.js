import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import { User } from '../models/index.js';
import { unauthorized, forbidden, asyncHandler } from '../lib/errors.js';

export function signToken(user) {
  return jwt.sign({ sub: user._id.toString() }, config.JWT_SECRET, { expiresIn: config.JWT_EXPIRES_IN });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, config.JWT_SECRET);
  } catch {
    return null;
  }
}

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

export function setAuthCookie(res, user) {
  res.cookie(config.COOKIE_NAME, signToken(user), cookieOptions());
}

export function clearAuthCookie(res) {
  res.clearCookie(config.COOKIE_NAME, { ...cookieOptions(), maxAge: undefined });
}

export function parseCookieHeader(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export const requireAuth = asyncHandler(async (req, _res, next) => {
  const token = req.cookies?.[config.COOKIE_NAME];
  const payload = token && verifyToken(token);
  if (!payload?.sub) throw unauthorized();
  const user = await User.findById(payload.sub);
  if (!user) throw unauthorized('Session is no longer valid');
  req.user = user;
  next();
});

const adminEmails = () => new Set(config.ADMIN_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));

/** An admin is a user with role 'admin', or one whose email is listed in ADMIN_EMAILS. */
export const isAdmin = (user) => Boolean(user) && (user.role === 'admin' || adminEmails().has(String(user.email || '').toLowerCase()));

/** Use after requireAuth. */
export function requireAdmin(req, _res, next) {
  if (!isAdmin(req.user)) return next(forbidden('Admins only'));
  return next();
}

/** The signed-in user's id from the cookie, without a database read (null when not signed in). */
export function userIdFromRequest(req) {
  const token = req.cookies?.[config.COOKIE_NAME];
  return (token && verifyToken(token)?.sub) || null;
}
