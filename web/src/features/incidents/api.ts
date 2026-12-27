import { ApiError, STUB_MODE, getDemoUser } from '../../lib/api';

/**
 * Small client for the incidents endpoints.
 * web/src/lib/api.ts is a hot file and cannot send custom headers, so this
 * helper sends Idempotency-Key, cookies and (in stub mode) X-Demo-User.
 * Every failure throws ApiError, including non-JSON replies and network errors.
 */

export interface MetaLocation {
  id: string;
  block: string;
  floor: string | null;
  room: string | null;
}

export interface MetaMess {
  id: string;
  name: string;
}

export interface MetaResponse {
  locations: MetaLocation[];
  messes: MetaMess[];
}

export interface CreateIncidentBody {
  category: string;
  severity: string;
  description: string;
  locationId?: string;
  messId?: string;
  meal?: string;
  occurredAt?: string;
}

export interface CreatedIncident {
  id: string;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

function networkError(): ApiError {
  return new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let payload: string | undefined;

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }
  // Same behaviour as lib/api.ts: stub mode only, and only with a chosen user.
  if (STUB_MODE) {
    const demoUser = getDemoUser();
    if (demoUser) headers['X-Demo-User'] = demoUser;
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: payload,
      credentials: 'include',
    });
  } catch {
    throw networkError();
  }

  let text: string;
  try {
    text = await res.text();
  } catch {
    throw networkError();
  }

  let data: unknown = null;
  if (text.length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError(
        res.status,
        'BAD_RESPONSE',
        `The server sent an unexpected reply (${res.status}).`,
      );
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

/** GET /api/meta */
export function fetchMeta(): Promise<MetaResponse> {
  return request<MetaResponse>('/api/meta');
}

/** POST /api/incidents — one Idempotency-Key per content, reused on retry. */
export function postIncident(
  body: CreateIncidentBody,
  idempotencyKey: string,
): Promise<CreatedIncident> {
  return request<CreatedIncident>('/api/incidents', {
    method: 'POST',
    body,
    idempotencyKey,
  });
}
