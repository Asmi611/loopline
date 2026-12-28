import { ApiError, STUB_MODE, getDemoUser } from '../../lib/api';

export interface AttachmentMeta {
  id: string;
  mime: string;
  size: number;
  createdAt: string;
}

/**
 * Private photo client. web/src/lib/api.ts always parses JSON, and `<img src>`
 * cannot send the stub header, so the gallery fetches bytes here as a Blob.
 */
function headers(extra: Record<string, string> = {}): Record<string, string> {
  const result: Record<string, string> = { Accept: 'application/json', ...extra };
  if (STUB_MODE) {
    const demoUser = getDemoUser();
    if (demoUser) result['X-Demo-User'] = demoUser;
  }
  return result;
}

async function toError(res: Response): Promise<ApiError> {
  let code = 'HTTP_ERROR';
  let message = `Request failed (${res.status}).`;
  try {
    const data = (await res.json()) as { error?: { code?: string; message?: string } } | null;
    code = data?.error?.code ?? code;
    message = data?.error?.message ?? message;
  } catch {
    // non-JSON reply: keep the generic message
  }
  return new ApiError(res.status, code, message);
}

/** GET /api/attachments/incidents/:id — metadata only. */
export async function fetchAttachmentList(incidentId: string): Promise<AttachmentMeta[]> {
  const res = await fetch(`/api/attachments/incidents/${encodeURIComponent(incidentId)}`, {
    headers: headers(),
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as AttachmentMeta[];
}

/** GET /api/attachments/:id — the photo bytes. */
export async function fetchAttachmentBlob(attachmentId: string): Promise<Blob> {
  const res = await fetch(`/api/attachments/${encodeURIComponent(attachmentId)}`, {
    headers: headers(),
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) throw await toError(res);
  return res.blob();
}

/** POST /api/attachments/incidents/:id — one file in the "photo" field. */
export async function postAttachment(incidentId: string, file: File): Promise<AttachmentMeta> {
  const form = new FormData();
  form.append('photo', file, file.name || 'photo.jpg');
  const res = await fetch(`/api/attachments/incidents/${encodeURIComponent(incidentId)}`, {
    method: 'POST',
    headers: headers({ Accept: 'application/json' }),
    credentials: 'include',
    body: form,
  });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as AttachmentMeta;
}
