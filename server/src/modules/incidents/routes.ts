import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import { events } from '../../core/events.js';
import { createIncident, parseCreateBody } from './service.js';
import {
  adminClose,
  getIncident,
  listEvents,
  listMine,
  parseAdminCloseBody,
  parseIncidentId,
  parseMineQuery,
} from './service.js';

export const router = Router();

const TEN_MINUTES_MS = 10 * 60 * 1000;
const MAX_KEYS = 200;

/**
 * 10 reports per user per 10 minutes.
 * core/limit.ts counts by IP, so this route builds its own limiter on the user id.
 * Same error shape as core/limit.ts.
 */
export const createIncidentLimiter = rateLimit({
  windowMs: TEN_MINUTES_MS,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // requireAuth runs first, so req.user is always set here.
  keyGenerator: (req: Request) => req.user?.id ?? 'anonymous',
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait and try again.' } },
  validate: { keyGeneratorIpFallback: false },
});

router.post(
  '/',
  requireAuth,
  requireRole('resident'),
  createIncidentLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');

      const key = (req.header('Idempotency-Key') ?? '').trim();
      if (key.length === 0 || key.length > MAX_KEYS) {
        throw new AppError(
          400,
          'IDEMPOTENCY_KEY_REQUIRED',
          `Send an Idempotency-Key header (1-${MAX_KEYS} characters).`,
        );
      }

      const input = parseCreateBody(req.body);
      const result = await createIncident({ input, user, idempotencyKey: key });

      // After commit, and only for a new incident.
      if (result.created) {
        await events.emit('incident.created', { incidentId: result.dto.id });
      }

      res.status(result.created ? 201 : 200).json(result.dto);
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/incidents?mine=1 — reported or supported by me, newest first, max 50.
router.get(
  '/',
  requireAuth,
  requireRole('resident'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      parseMineQuery(req.query);
      res.json(await listMine(user));
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/incidents/:id — full detail or a redacted summary.
router.get(
  '/:id',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const id = parseIncidentId(req.params.id);
      res.json(await getIncident(id, user));
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/incidents/:id/events — only for viewers with full detail.
router.get(
  '/:id/events',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const id = parseIncidentId(req.params.id);
      res.json(await listEvents(id, user));
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/incidents/:id/admin-close — admin override, with a reason and version.
router.post(
  '/:id/admin-close',
  requireAuth,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const id = parseIncidentId(req.params.id);
      const input = parseAdminCloseBody(req.body);
      const dto = await adminClose({ incidentId: id, input, user });
      // After commit, and only when the transition succeeded.
      await events.emit('incident.transitioned', { incidentId: id });
      res.json(dto);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
