import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { requireAuth } from './core/auth.js';
import { pool } from './core/db.js';
import { AppError, errorHandler } from './core/errors.js';
import { runJobs } from './core/jobs.js';
import { router as attachmentsRoutes } from './modules/attachments/routes.js';
import { router as authRoutes } from './modules/auth/routes.js';
import { router as communityRoutes } from './modules/community/routes.js';
import { router as incidentsRoutes } from './modules/incidents/routes.js';
import { router as insightsRoutes } from './modules/insights/routes.js';
import { router as notificationsRoutes } from './modules/notifications/routes.js';
import { router as resolutionRoutes } from './modules/resolution/routes.js';
import { router as staffRoutes } from './modules/staff/routes.js';
import { router as workerRoutes } from './modules/worker/routes.js';

export const app = express();
app.set('trust proxy', 1);

app.use(express.json());
app.use(cookieParser());

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.get('/api/meta', requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const locations = await pool.query(
      'select id, block, floor, room from locations order by block, floor, room',
    );
    const messes = await pool.query('select id, name from messes order by name');
    res.json({ locations: locations.rows, messes: messes.rows });
  } catch (err) {
    next(err);
  }
});

app.post('/api/jobs/tick', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const secret = process.env.JOB_SECRET;
    if (!secret || req.header('X-Job-Secret') !== secret) {
      throw new AppError(403, 'FORBIDDEN', 'Bad job secret.');
    }
    const result = await runJobs();
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/incidents', incidentsRoutes);
app.use('/api/community', communityRoutes);
app.use('/api/attachments', attachmentsRoutes);
app.use('/api/resolution', resolutionRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/worker', workerRoutes);
app.use('/api/insights', insightsRoutes);
app.use('/api/notifications', notificationsRoutes);

// Unknown /api route: JSON 404. Never index.html.
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found.' } });
});

// Production: serve the built web app, and fall back to index.html for page routes.
if (process.env.NODE_ENV === 'production') {
  const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');
  app.use(express.static(webDir));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    res.sendFile(path.join(webDir, 'index.html'));
  });
}

app.use(errorHandler);
