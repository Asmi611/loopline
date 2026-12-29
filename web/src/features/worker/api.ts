import type { Status } from '../../../../shared/contract';
import { ApiError } from '../../lib/api';

export type WorkerAction = 'start' | 'need_part' | 'done';

export interface WorkerTaskDTO {
  code: number;
  category: string;
  severity: string;
  description: string;
  block: string | null;
  floor: string | null;
  room: string | null;
  status: Status;
  version: number;
  due: string | null;
}

export interface WorkerActionBody {
  action: WorkerAction;
  version: number;
  reason?: string;
  reviewAt?: string;
}

export function readHashToken(hash: string): string {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return '';
  return trimmed;
}

function networkError(): ApiError {
  return new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
}

async function workerRequest<T>(
  path: string,
  token: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Worker-Token': token,
  };
  let payload: string | undefined;

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: payload,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw networkError();
  }

  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw networkError();
  }

  let data: unknown = null;
  if (text.length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError(res.status, 'BAD_RESPONSE', 'Unexpected response from the server.');
    }
  }

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'HTTP_ERROR',
      err?.message ?? `Request failed (${res.status}).`,
    );
  }

  return data as T;
}

export function fetchWorkerTask(token: string, signal?: AbortSignal): Promise<WorkerTaskDTO> {
  return workerRequest<WorkerTaskDTO>('/api/worker/task', token, { signal });
}

export function sendWorkerAction(
  token: string,
  body: WorkerActionBody,
  signal?: AbortSignal,
): Promise<WorkerTaskDTO> {
  return workerRequest<WorkerTaskDTO>('/api/worker/task/action', token, {
    method: 'POST',
    body,
    signal,
  });
}
