import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import { events } from '../../core/events.js';
import { findSimilar, flagIncident, parseFlagBody, supportIncident } from './service.js';

export const router = Router();

const TEN_MINUTES_MS = 10 * 60 * 1000;

/**
 * 30 support taps per user per 10 minutes.
 * core/limit.ts counts by IP, so this route builds its own limiter on the user id.
 * Same error shape as core/limit.ts.
 */
export const supportLimiter = rateLimit({
  windowMs: TEN_MINUTES_MS,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // requireAuth runs first, so req.user is always set here.
  keyGenerator: (req: Request) => req.user?.id ?? 'anonymous',
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many support taps. Wait a few minutes and try again.',
    },
  },
  validate: { keyGeneratorIpFallback: false },
});

// Mounted at /api/community in app.ts, so the full paths are
// POST /api/community/incidents/:id/support, POST /api/community/incidents/:id/flag
// and GET /api/community/similar.

// POST /api/community/incidents/:id/support — "I'm affected too", idempotent.
router.post(
  '/incidents/:id/support',
  requireAuth,
  requireRole('resident'),
  supportLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const result = await supportIncident({ rawIncidentId: req.params.id, user });
      // After commit, and only when a new supporter row was added.
      if (result.added) {
        await events.emit('incident.supported', { incidentId: result.incidentId });
      }
      res.json({ supporterCount: result.supporterCount });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/community/incidents/:id/flag — warden only, needs a reason.
// Marks the incident and writes one timeline event. Never changes status.
router.post(
  '/incidents/:id/flag',
  requireAuth,
  requireRole('warden'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const input = parseFlagBody(req.body);
      res.json(await flagIncident({ rawIncidentId: req.params.id, input, user }));
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/community/similar?category&locationId&messId&meal — summaries, max 5.
router.get(
  '/similar',
  requireAuth,
  requireRole('resident'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      res.json(await findSimilar({ query: req.query, viewer: user }));
    } catch (err) {
      next(err);
    }
  },
);

export default router;
