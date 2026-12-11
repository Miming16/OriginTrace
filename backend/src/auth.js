import jwt from 'jsonwebtoken';
import { config } from './config.js';

export const SESSION_COOKIE_NAME = 'origintrace_session';
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

const cookieSecurityOptions = {
  httpOnly: true,
  secure: config.frontendOrigin.startsWith('https://'),
  sameSite: 'lax',
  path: '/',
};

export const sessionCookieOptions = {
  ...cookieSecurityOptions,
  maxAge: SESSION_TTL_SECONDS * 1000,
};

export const clearedSessionCookieOptions = cookieSecurityOptions;

export function signUserToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, email: user.email },
    config.jwtSecret,
    { expiresIn: SESSION_TTL_SECONDS },
  );
}

export function requireAuth(req, res, next) {
  const header = req.get('authorization');
  const cookiePrefix = `${SESSION_COOKIE_NAME}=`;
  const sessionCookie = req.get('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(cookiePrefix));
  const cookieToken = sessionCookie?.slice(cookiePrefix.length) || null;
  const token = header === undefined
    ? cookieToken
    : header.startsWith('Bearer ')
      ? header.slice(7)
      : null;

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    req.user = jwt.verify(token, config.jwtSecret);
    return next();
  } catch {
    if (header === undefined && cookieToken) {
      res.clearCookie(SESSION_COOKIE_NAME, clearedSessionCookieOptions);
    }
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    return next();
  };
}