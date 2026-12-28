import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { events } from '../../core/events.js';
import { limiter } from '../../core/limit.js';
import { applyWorkerAction, getWorkerTask } from './service.js';

export const router = Router();

router.use(limiter(30, 10 * 60 * 1000));

// GET /api/worker/task — read-only task view (sets first_opened_at once).
router.get('/task', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getWorkerTask(req.header('X-Worker-Token')));
  } catch (err) {
    next(err);
  }
});

// POST /api/worker/task/action — start | need_part | done via expiring ticket token.
router.post('/task/action', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await applyWorkerAction(req.header('X-Worker-Token'), req.body);
    // After commit, and only when the transition succeeded.
    await events.emit('incident.transitioned', { incidentId: result.incidentId });
    res.json(result.task);
  } catch (err) {
    next(err);
  }
});

export default router;
