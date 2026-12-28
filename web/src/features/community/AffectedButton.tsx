import { useEffect, useState } from 'react';
import type { IncidentDTO, Role } from '../../../../shared/contract';
import { ApiError, api } from '../../lib/api';
import { viewerRole } from '../incidents/role';

export interface AffectedButtonProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

const CLOSED_STATUSES = ['verified_closed', 'closed_unverified'];
const REASON_MAX = 1000;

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
 * Wardens and admins only see the count. Only residents get the support button,
 * because only residents can add support (the server also checks this).
 * Wardens get "Flag as suspicious" with a reason. The server checks the role.
 */
export function AffectedButton({ incident, onChanged }: AffectedButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(null);

  const [flagOpen, setFlagOpen] = useState(false);
  const [flagReason, setFlagReason] = useState('');
  const [flagBusy, setFlagBusy] = useState(false);
  const [flagError, setFlagError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setFlagOpen(false);
    setFlagReason('');
    setFlagBusy(false);
    setFlagError(null);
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

  async function sendFlag() {
    if (flagBusy || incident.flagged) return;
    const trimmed = flagReason.trim();
    if (trimmed.length === 0) {
      setFlagError('Give a reason.');
      return;
    }
    setFlagBusy(true);
    setFlagError(null);
    try {
      await api<{ flagged: boolean }>(`/api/community/incidents/${incident.id}/flag`, {
        method: 'POST',
        body: { reason: trimmed },
      });
      setFlagBusy(false);
      setFlagOpen(false);
      setFlagReason('');
      onChanged();
    } catch (err) {
      setFlagBusy(false);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 403) {
        setFlagError('Only wardens can flag an incident.');
        return;
      }
      if (status === 404) {
        setFlagError('This incident was not found.');
        return;
      }
      setFlagError(
        err instanceof ApiError ? err.message : 'Could not flag this incident. Try again.',
      );
    }
  }

  if (staff) {
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>
          {countText}.
        </p>

        {incident.flagged ? (
          <p style={{ margin: '8px 0 0' }}>
            <span className="badge">Flagged</span>
          </p>
        ) : null}

        {role === 'warden' && !incident.flagged ? (
          <div style={{ marginTop: 8 }}>
            {flagOpen ? (
              <div>
                <p className="muted" style={{ margin: '0 0 8px' }}>
                  A flag marks this incident as suspicious for staff. Nothing is hidden or
                  deleted. The reason is saved in the timeline.
                </p>
                <label htmlFor="flag-reason">
                  <strong>Reason</strong> (required)
                </label>
                <textarea
                  id="flag-reason"
                  name="flag-reason"
                  className="field"
                  style={{ minHeight: 88 }}
                  maxLength={REASON_MAX}
                  value={flagReason}
                  aria-describedby={flagError ? 'flag-error' : undefined}
                  onChange={(event) => setFlagReason(event.target.value)}
                  disabled={flagBusy}
                />
                {flagError ? (
                  <p className="error" id="flag-error" role="alert" style={{ margin: '0 0 8px' }}>
                    {flagError}
                  </p>
                ) : null}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ flex: '1 1 140px', minHeight: 44 }}
                    onClick={() => void sendFlag()}
                    disabled={flagBusy}
                  >
                    {flagBusy ? 'Sending…' : 'Send flag'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ flex: '1 1 100px', minHeight: 44 }}
                    onClick={() => {
                      setFlagOpen(false);
                      setFlagError(null);
                    }}
                    disabled={flagBusy}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div>
                {flagError ? (
                  <p className="error" role="alert" style={{ margin: '0 0 8px' }}>
                    {flagError}
                  </p>
                ) : null}
                <button
                  type="button"
                  className="btn"
                  style={{ width: '100%', minHeight: 44 }}
                  onClick={() => {
                    setFlagError(null);
                    setFlagOpen(true);
                  }}
                >
                  Flag as suspicious
                </button>
              </div>
            )}
          </div>
        ) : null}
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

      {/* Staff returned above. Do not require role === 'resident': the role is
          unknown until GET /api/auth/me exists. The server checks it anyway. */}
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
    </div>
  );
}

export default AffectedButton;
