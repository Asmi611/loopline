import type { IncidentDTO, Role, Status } from '../../../../shared/contract';
import { ApiError, STUB_MODE, getDemoUser } from '../../lib/api';

export interface StaffQueueItemDTO extends IncidentDTO {
  ageHours: number;
  overdue: boolean;
  relatedCount: number;
}

export interface AssignResult {
  incident: IncidentDTO;
  workerUrl: string;
}

export interface RevokeLinkResult {
  ok: true;
  revokedCount: number;
}

export interface StaffQueueFilters {
  status?: Status | '';
  category?: string;
}

export interface StaffStatusBody {
  version: number;
  action: 'start' | 'need_part' | 'done';
  reason?: string;
  reviewAt?: string;
}

interface MeResponse {
  user?: { id: string; name: string; role: Role; block?: string | null };
}

function networkError(): ApiError {
  return new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
}

async function request<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let payload: string | undefined;

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }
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
      cache: 'no-store',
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
        `Unexpected server response (${res.status}).`,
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

/** Resolve viewer role from GET /api/auth/me, with stub-mode fallback only. */
export async function getViewerRole(): Promise<Role | null> {
  try {
    const me = await request<MeResponse>('/api/auth/me');
    if (me?.user?.role) return me.user.role;
  } catch {
    // Fall back only when stub mode is enabled.
  }

  if (!STUB_MODE) return null;

  const email = (getDemoUser() ?? '').trim().toLowerCase();
  if (email.startsWith('admin')) return 'admin';
  if (email.startsWith('warden')) return 'warden';
  if (email.includes('@')) return 'resident';
  return null;
}

export function fetchStaffQueue(filters: StaffQueueFilters = {}): Promise<StaffQueueItemDTO[]> {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.category) params.set('category', filters.category);
  const qs = params.toString();
  return request<StaffQueueItemDTO[]>(`/api/staff/queue${qs ? `?${qs}` : ''}`);
}

export function acknowledgeIncident(id: string, version: number): Promise<IncidentDTO> {
  return request<IncidentDTO>(`/api/staff/incidents/${encodeURIComponent(id)}/acknowledge`, {
    method: 'POST',
    body: { version },
  });
}

export function assignIncident(
  id: string,
  body: { version: number; workerName: string; dueAt: string },
): Promise<AssignResult> {
  return request<AssignResult>(`/api/staff/incidents/${encodeURIComponent(id)}/assign`, {
    method: 'POST',
    body,
  });
}

export function updateStaffStatus(id: string, body: StaffStatusBody): Promise<IncidentDTO> {
  return request<IncidentDTO>(`/api/staff/incidents/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    body,
  });
}

export function revokeWorkerLink(id: string): Promise<RevokeLinkResult> {
  return request<RevokeLinkResult>(`/api/staff/incidents/${encodeURIComponent(id)}/revoke-link`, {
    method: 'POST',
  });
}
