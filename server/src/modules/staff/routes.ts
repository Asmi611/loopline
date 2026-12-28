import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import { events } from '../../core/events.js';
import {
  acknowledgeIncident,
  assignIncident,
  listQueue,
  parseQueueQuery,
  revokeIncidentLink,
  updateIncidentStatus,
} from './service.js';

export const router = Router();

// GET /api/staff/queue — not-closed incidents by default, with optional status/category filters.
router.get(
  '/queue',
  requireAuth,
  requireRole('warden', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const query = parseQueueQuery(req.query);
      res.json(await listQueue(user, query));
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/staff/incidents/:id/acknowledge — open/reopened -> acknowledged.
router.post(
  '/incidents/:id/acknowledge',
  requireAuth,
  requireRole('warden', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const dto = await acknowledgeIncident({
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

// POST /api/staff/incidents/:id/assign — assign worker with dueAt and return one-time link.
router.post(
  '/incidents/:id/assign',
  requireAuth,
  requireRole('warden', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const result = await assignIncident({
        rawIncidentId: req.params.id,
        body: req.body,
        user,
      });
      // After commit, and only when the transition succeeded.
      await events.emit('incident.transitioned', { incidentId: result.incident.id });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/staff/incidents/:id/revoke-link — revoke any active worker link for this incident.
router.post(
  '/incidents/:id/revoke-link',
  requireAuth,
  requireRole('warden', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await revokeIncidentLink({ rawIncidentId: req.params.id }));
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/staff/incidents/:id/status — start | need_part | done (warden only per BLUEPRINT §4).
router.post(
  '/incidents/:id/status',
  requireAuth,
  requireRole('warden'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      const dto = await updateIncidentStatus({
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
