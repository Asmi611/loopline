import type { Role } from '../../../../shared/contract';
import { STUB_MODE, getDemoUser } from '../../lib/api';
import { fetchMe } from './api';

/**
 * Who is looking at the page?
 *
 * GET /api/auth/me is the real answer, but Dev 4 has not built it yet.
 * So: ask the server first. If that call fails and stub mode is on, read the
 * demo user from lib/api and map the email to a role.
 *
 * The stub user can change without a page reload, so call this again on every
 * reload (the 15 s refresh does that). When /auth/me exists, only this file
 * changes — the extra fallback then never runs.
 */
export async function viewerRole(): Promise<Role | null> {
  try {
    const me = await fetchMe();
    if (me?.user?.role) return me.user.role;
  } catch {
    // Not built yet (404), or no session (401). Try the demo user below.
  }

  if (!STUB_MODE) return null;

  const email = (getDemoUser() ?? '').trim().toLowerCase();
  if (email.startsWith('admin')) return 'admin';
  if (email.startsWith('warden')) return 'warden';
  if (email.includes('@')) return 'resident';
  return null;
}
