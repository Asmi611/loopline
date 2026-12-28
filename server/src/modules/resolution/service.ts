import { z } from 'zod';
import type { IncidentDTO } from '../../../../shared/contract.js';
import { withTx } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { notify } from '../../core/notify.js';
import { applyTransition } from '../../core/stateMachine.js';
import { getIncident, parseIncidentId } from '../incidents/service.js';

const REASON_MAX = 1000;
const NO_NUL_MESSAGE = 'Use plain text. A NUL character is not allowed.';

function hasNoNul(value: string): boolean {
  return !value.includes('\u0000');
}

const versionField = z.number().int().nonnegative();

export const confirmSchema = z.object({
  version: versionField,
  reason: z
    .string()
    .trim()
    .max(REASON_MAX, 'Keep the reason under 1000 characters.')
    .refine(hasNoNul, NO_NUL_MESSAGE)
    .optional(),
});

export const reopenSchema = z.object({
  version: versionField,
  reason: z
    .string()
    .trim()
    .min(1, 'Give a reason.')
    .max(REASON_MAX, 'Keep the reason under 1000 characters.')
    .refine(hasNoNul, NO_NUL_MESSAGE),
});

export type ResolutionBody = { version: number; reason?: string };

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first
      ? `${first.path.join('.') || 'body'}: ${first.message}`
      : 'Invalid body.';
    throw new AppError(422, 'VALIDATION', message);
  }
  return parsed.data;
}

export function parseConfirmBody(body: unknown): ResolutionBody {
  return parseBody(confirmSchema, body);
}

export function parseReopenBody(body: unknown): ResolutionBody {
  return parseBody(reopenSchema, body);
}

export interface ResolutionUser {
  id: string;
  name: string;
  role: 'resident' | 'warden' | 'admin';
  block: string | null;
}

/**
 * Run 'confirm' or 'reopen' through applyTransition in one transaction.
 * On reopen, live worker links are revoked and the owner is notified in the
 * same transaction. The caller emits 'incident.transitioned' after this returns.
 */
async function runResolution(options: {
  rawIncidentId: unknown;
  action: 'confirm' | 'reopen';
  input: ResolutionBody;
  user: ResolutionUser;
}): Promise<IncidentDTO> {
  const { rawIncidentId, action, input, user } = options;
  const incidentId = parseIncidentId(rawIncidentId);

  await withTx(async (client) => {
    const row = await applyTransition(client, {
      incidentId,
      action,
      actor: { id: user.id, role: 'resident', label: 'Resident' },
      expectedVersion: input.version,
      reason: input.reason,
    });

    // applyTransition already sets revoked_at on live assignments for 'reopen'.
    if (action === 'reopen' && row.owner_id) {
      await notify(client, {
        recipientId: row.owner_id,
        incidentId,
        body: `Incident #${row.code} was reopened by the resident. Please check it again.`,
        key: `reopen:${incidentId}:${row.reopen_count}`,
      });
    }
  });

  // Read outside the write transaction: the row is committed by now.
  return getIncident(incidentId, user);
}

export async function confirmIncident(options: {
  rawIncidentId: unknown;
  body: unknown;
  user: ResolutionUser;
}): Promise<IncidentDTO> {
  const input = parseConfirmBody(options.body);
  return runResolution({
    rawIncidentId: options.rawIncidentId,
    action: 'confirm',
    input,
    user: options.user,
  });
}

export async function reopenIncident(options: {
  rawIncidentId: unknown;
  body: unknown;
  user: ResolutionUser;
}): Promise<IncidentDTO> {
  const input = parseReopenBody(options.body);
  return runResolution({
    rawIncidentId: options.rawIncidentId,
    action: 'reopen',
    input,
    user: options.user,
  });
}
