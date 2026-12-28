import { Router } from 'express';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { requireAuth, requireRole } from '../../core/auth.js';
import { AppError } from '../../core/errors.js';
import { MAX_PHOTO_BYTES, getAttachment, listAttachments, uploadAttachment } from './service.js';

export const router = Router();

// Mounted at /api/attachments in app.ts, so the full paths are
// POST /api/attachments/incidents/:id, GET /api/attachments/incidents/:id
// and GET /api/attachments/:id.

const TEN_MINUTES_MS = 10 * 60 * 1000;

/**
 * 10 photo uploads per user per 10 minutes.
 * core/limit.ts counts by IP, so this route builds its own limiter on the user id.
 * Same error shape as core/limit.ts.
 */
export const uploadLimiter = rateLimit({
  windowMs: TEN_MINUTES_MS,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // requireAuth runs first, so req.user is always set here.
  keyGenerator: (req: Request) => req.user?.id ?? 'anonymous',
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many photo uploads. Wait a few minutes and try again.',
    },
  },
  validate: { keyGeneratorIpFallback: false },
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 0 },
}).single('photo');

/** Turn multer errors into JSON AppErrors with a clear status. */
function photoUpload(req: Request, res: Response, next: NextFunction): void {
  upload(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Photo is too large. Max 2 MB.'));
        return;
      }
      next(new AppError(422, 'VALIDATION', 'photo: send one file in the "photo" field.'));
      return;
    }
    next(err);
  });
}

const uploadOne: RequestHandler = photoUpload;

// POST /api/attachments/incidents/:id — upload one photo (reporter or supporter).
router.post(
  '/incidents/:id',
  requireAuth,
  requireRole('resident'),
  uploadLimiter,
  uploadOne,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      if (!req.file) {
        throw new AppError(422, 'VALIDATION', 'photo: a photo file is required.');
      }
      const meta = await uploadAttachment({
        rawIncidentId: req.params.id,
        user,
        data: req.file.buffer,
      });
      res.status(201).json(meta);
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/attachments/incidents/:id — photo metadata, no bytes.
router.get(
  '/incidents/:id',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
      res.json(await listAttachments({ rawIncidentId: req.params.id, user }));
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/attachments/:id — the private photo bytes, after a visibility check.
router.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.user;
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first.');
    const file = await getAttachment({ rawAttachmentId: req.params.id, user });
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Length', String(file.data.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.data);
  } catch (err) {
    next(err);
  }
});

export default router;
