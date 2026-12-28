import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import {
  ackAlert,
  getDashboard,
  getRepeatHistory,
  listAlerts,
  registerInsightListeners,
  resolveAlert,
} from './service.js';

registerInsightListeners();

export const router = Router();

const idParamSchema = z.object({ id: z.string().uuid() });
const resolveBodySchema = z.object({
  outcome: z.string().trim().min(1, 'Outcome is required.').max(1000),
});

router.get(
  '/alerts',
  requireAuth,
  requireRole('warden', 'admin'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const alerts = await listAlerts();
      res.json({ alerts });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/alerts/:id/ack',
  requireAuth,
  requireRole('warden', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const params = idParamSchema.safeParse(req.params);
      if (!params.success) throw new AppError(400, 'BAD_REQUEST', 'Invalid alert id.');
      const result = await ackAlert(params.data.id, req.user!.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/alerts/:id/resolve',
  requireAuth,
  requireRole('warden', 'admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const params = idParamSchema.safeParse(req.params);
      if (!params.success) throw new AppError(400, 'BAD_REQUEST', 'Invalid alert id.');
      const body = resolveBodySchema.safeParse(req.body);
      if (!body.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Outcome is required to resolve an alert.');
      }
      const result = await resolveAlert(params.data.id, req.user!.id, body.data.outcome);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

const repeatQuerySchema = z.object({
  category: z.string().trim().min(1),
  locationId: z.string().uuid().optional(),
  messId: z.string().uuid().optional(),
});

router.get('/repeat', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = repeatQuerySchema.safeParse(req.query);
    if (!parsed.success || (!parsed.data.locationId && !parsed.data.messId)) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'category and at least one of locationId or messId are required.',
      );
    }
    const includeRecent = req.user!.role === 'warden' || req.user!.role === 'admin';
    const data = await getRepeatHistory({
      category: parsed.data.category,
      locationId: parsed.data.locationId,
      messId: parsed.data.messId,
      includeRecent,
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get(
  '/dashboard',
  requireAuth,
  requireRole('warden', 'admin'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getDashboard();
      res.json(data);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
