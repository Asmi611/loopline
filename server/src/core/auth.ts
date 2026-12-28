import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from './db.js';
import { AppError } from './errors.js';

export interface AuthUser {
  id: string;
  name: string;
  role: 'resident' | 'warden' | 'admin';
  block: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const COOKIE = 'sid';

function sessionSecret(): string {
  return process.env.SESSION_SECRET ?? 'change-me';
}

export function signSession(userId: string): string {
  return jwt.sign({ sub: userId }, sessionSecret(), { expiresIn: '7d' });
}

export const SESSION_COOKIE = COOKIE;

async function userById(id: string): Promise<AuthUser | null> {
  const { rows } = await pool.query<AuthUser>(
    'select id, name, role, block from users where id = $1',
    [id],
  );
  return rows[0] ?? null;
}

/** Stub mode is local only: it must never run in production. */
function stubModeEnabled(): boolean {
  return process.env.AUTH_STUB === '1' && process.env.NODE_ENV !== 'production';
}

async function userByEmail(email: string): Promise<AuthUser | null> {
  const { rows } = await pool.query<AuthUser>(
    'select id, name, role, block from users where email = $1',
    [email],
  );
  return rows[0] ?? null;
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    // In stub mode the demo header wins over an old sid cookie, so the user switcher works.
    const stubUser = req.header('X-Demo-User');
    if (stubModeEnabled() && stubUser) {
      const user = await userByEmail(stubUser);
      if (user) {
        req.user = user;
        next();
        return;
      }
      // Unknown demo email: fall back to the cookie below.
    }

    const token = (req.cookies as Record<string, string | undefined> | undefined)?.[COOKIE];
    if (token) {
      try {
        const payload = jwt.verify(token, sessionSecret());
        const id = typeof payload === 'object' && payload !== null ? payload.sub : undefined;
        if (typeof id === 'string') {
          const user = await userById(id);
          if (user) {
            req.user = user;
            next();
            return;
          }
        }
      } catch {
        // Bad or expired token: fall through to 401.
      }
    }

    throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
  } catch (err) {
    next(err);
  }
}

export function requireRole(...roles: AuthUser['role'][]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in first.'));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new AppError(403, 'FORBIDDEN', 'Your role cannot do this.'));
      return;
    }
    next();
  };
}
