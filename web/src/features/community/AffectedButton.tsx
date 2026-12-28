import { useEffect, useState } from 'react';
import type { IncidentDTO, Role } from '../../../../shared/contract';
import { ApiError, api } from '../../lib/api';
import { viewerRole } from '../incidents/role';

export interface AffectedButtonProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

const CLOSED_STATUSES = ['verified_closed', 'closed_unverified'];

/**
 * The server shows reporterName only to staff and to the reporter (dto.ts).
 * Staff cannot report, so a non-reporter with a reporter name is staff.
 * This stays true even when viewerRole() guesses the wrong role from a
 * stale session cookie.
 */
function looksLikeStaff(incident: IncidentDTO): boolean {
  return !incident.isReporter && !incident.isSupporter && incident.reporterName !== null;
}

function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'This incident was not found.';
    return err.message;
  }
  return 'Could not add your support. Try again.';
}

/**
 * "I'm affected too" button. One tap per resident; repeats do not add a count.
 * Wardens and admins only see the count. Only residents get the button,
 * because only residents can add support (the server also checks this).
 */
export function AffectedButton({ incident, onChanged }: AffectedButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(null);

  useEffect(() => {
    let live = true;
    viewerRole()
      .then((now) => {
        if (live) setRole(now);
      })
      .catch(() => {
        if (live) setRole(null);
      });
    return () => {
      live = false;
    };
  }, [incident.id]);

  if (CLOSED_STATUSES.includes(incident.status)) return null;

  const count = incident.supporterCount;
  const countText = `${count} ${count === 1 ? 'resident is' : 'residents are'} affected`;
  const staff = role === 'warden' || role === 'admin' || looksLikeStaff(incident);
  const disabled = busy || incident.isReporter || incident.isSupporter;

  async function send() {
    if (disabled || staff) return;
    setBusy(true);
    setError(null);
    try {
      await api<{ supporterCount: number }>(`/api/community/incidents/${incident.id}/support`, {
        method: 'POST',
      });
      setBusy(false);
      onChanged();
    } catch (err) {
      setBusy(false);
      setError(messageFor(err));
    }
  }

  if (staff) {
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>
          {countText}.
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <p className="muted" style={{ margin: '0 0 8px' }}>
        {countText}.{' '}
        {incident.isReporter
          ? 'You reported this. The reporter cannot add support.'
          : incident.isSupporter
            ? 'You are affected too.'
            : 'Add your voice so the warden sees how many residents are affected.'}
      </p>

      {error ? (
        <p className="error" role="alert" style={{ margin: '0 0 8px' }}>
          {error}
        </p>
      ) : null}

      {role === 'resident' ? (
        <button
          type="button"
          className="btn btn-primary"
          style={{ width: '100%', minHeight: 44 }}
          onClick={() => void send()}
          disabled={disabled}
        >
          {busy
            ? 'Adding…'
            : incident.isReporter
              ? 'You reported this'
              : incident.isSupporter
                ? 'You are affected too'
                : "I'm affected too"}
        </button>
      ) : null}
    </div>
  );
}

export default AffectedButton;
