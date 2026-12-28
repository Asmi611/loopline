import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../core/auth.js';
import { pool } from '../../core/db.js';
import { AppError } from '../../core/errors.js';

export const router = Router();

const idParamSchema = z.object({ id: z.string().uuid() });

router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { rows } = await pool.query<{
      id: string;
      incident_id: string | null;
      body: string;
      read_at: Date | null;
      created_at: Date;
    }>(
      `select id, incident_id, body, read_at, created_at
       from notifications
       where recipient_id = $1
       order by created_at desc
       limit 20`,
      [userId],
    );

    const countRes = await pool.query<{ unread: number }>(
      `select count(*)::int as unread
       from notifications
       where recipient_id = $1 and read_at is null`,
      [userId],
    );

    res.json({
      unreadCount: countRes.rows[0]?.unread ?? 0,
      notifications: rows.map((r) => ({
        id: r.id,
        incidentId: r.incident_id,
        body: r.body,
        readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/read', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const params = idParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new AppError(400, 'BAD_REQUEST', 'Invalid notification id.');
    }

    const { rows } = await pool.query<{ id: string; read_at: Date }>(
      `update notifications
       set read_at = coalesce(read_at, now())
       where id = $1 and recipient_id = $2
       returning id, read_at`,
      [params.data.id, req.user!.id],
    );

    const updated = rows[0];
    if (!updated) {
      throw new AppError(404, 'NOT_FOUND', 'Notification not found.');
    }

    res.json({ id: updated.id, readAt: new Date(updated.read_at).toISOString() });
  } catch (err) {
    next(err);
  }
});

export default router;
