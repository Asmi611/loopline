import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';

export function limiter(max: number, windowMs: number): RequestHandler {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait and try again.' } },
  });
}
