export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
}

const DEMO_USER_KEY = 'loopline.demoUser';

export const DEMO_USERS = [
  'resident1@demo.test',
  'resident2@demo.test',
  'resident3@demo.test',
  'resident4@demo.test',
  'warden@demo.test',
  'admin@demo.test',
] as const;

export const STUB_MODE = import.meta.env.VITE_AUTH_STUB === '1';

export function getDemoUser(): string | null {
  try {
    return localStorage.getItem(DEMO_USER_KEY);
  } catch {
    return null;
  }
}

export function setDemoUser(email: string | null): void {
  try {
    if (email) localStorage.setItem(DEMO_USER_KEY, email);
    else localStorage.removeItem(DEMO_USER_KEY);
  } catch {
    // storage blocked: stub mode just will not persist
  }
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: BodyInit | undefined;

  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  if (STUB_MODE) {
    const demoUser = getDemoUser();
    if (demoUser) headers['X-Demo-User'] = demoUser;
  }

  const url = path.startsWith('/api/') ? path : `/api${path.startsWith('/') ? path : `/${path}`}`;
  const res = await fetch(url, { method, headers, body, credentials: 'include' });

  const text = await res.text();
  const data: unknown = text.length > 0 ? JSON.parse(text) : null;

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Request failed (${res.status}).`);
  }

  return data as T;
}
