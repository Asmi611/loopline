import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import { events } from '../../core/events.js';
import { confirmIncident, reopenIncident } from './service.js';

export const router = Router();

// Mounted at /api/resolution in app.ts, so the full paths are
// POST /api/resolution/incidents/:id/confirm and .../reopen.

// POST /api/resolution/incidents/:id/confirm — reporter confirms the fix.
router.post(
  '/incidents/:id/confirm',
  requireAuth,
  requireRole('resident'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const dto = await confirmIncident({
        rawIncidentId: req.params.id,
        body: req.body,
        user,
      });
      // After commit, and only when the transition succeeded.
      await events.emit('incident.transitioned', { incidentId: dto.id });
      res.json(dto);
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/resolution/incidents/:id/reopen — reporter rejects the fix, with a reason.
router.post(
  '/incidents/:id/reopen',
  requireAuth,
  requireRole('resident'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const dto = await reopenIncident({
        rawIncidentId: req.params.id,
        body: req.body,
        user,
      });
      // After commit, and only when the transition succeeded.
      await events.emit('incident.transitioned', { incidentId: dto.id });
      res.json(dto);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
