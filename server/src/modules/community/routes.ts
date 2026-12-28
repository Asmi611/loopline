import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import { events } from '../../core/events.js';
import { findSimilar, supportIncident } from './service.js';

export const router = Router();

// Mounted at /api/community in app.ts, so the full paths are
// POST /api/community/incidents/:id/support and GET /api/community/similar.

// POST /api/community/incidents/:id/support — "I'm affected too", idempotent.
router.post(
  '/incidents/:id/support',
  requireAuth,
  requireRole('resident'),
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
