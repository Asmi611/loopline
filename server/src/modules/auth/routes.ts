import { Router } from 'express';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { SESSION_COOKIE, requireAuth, signSession } from '../../core/auth.js';
import { pool } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { limiter } from '../../core/limit.js';

export const router = Router();

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

const loginLimiter = limiter(10, 15 * 60 * 1000);

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  };
}

function checkOrigin(req: Request, _res: Response, next: NextFunction): void {
  const origin = req.header('origin');
  if (!origin) {
    next();
    return;
  }

  const allowed = new Set<string>();
  const appUrl = process.env.APP_URL;
  if (appUrl) {
    try {
      allowed.add(new URL(appUrl).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  const host = req.get('host');
  if (host) {
    allowed.add(`${req.protocol}://${host}`);
  }

  if (!allowed.has(origin)) {
    next(new AppError(403, 'FORBIDDEN', 'Cross-origin auth request rejected.'));
    return;
  }
  next();
}

interface UserLoginRow {
  id: string;
  name: string;
  role: 'resident' | 'warden' | 'admin';
  block: string | null;
  password_hash: string;
}

router.post(
  '/login',
  checkOrigin,
  loginLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Valid email and password are required.');
      }

      const { email, password } = parsed.data;
      const { rows } = await pool.query<UserLoginRow>(
        'select id, name, role, block, password_hash from users where lower(email) = lower($1)',
        [email],
      );
      const user = rows[0];
      const ok = user ? await bcrypt.compare(password, user.password_hash) : false;

      if (!user || !ok) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const token = signSession(user.id);
      res.cookie(SESSION_COOKIE, token, cookieOptions());
      res.json({
        user: {
          id: user.id,
          name: user.name,
          role: user.role,
          block: user.block,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post('/logout', checkOrigin, (_req: Request, res: Response) => {
  const opts = cookieOptions();
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path,
  });
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req: Request, res: Response) => {
  res.json({ user: req.user });
});

export default router;
