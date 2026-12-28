import { useState } from 'react';
import type { IncidentDTO } from '../../../../shared/contract';
import { ApiError, api } from '../../lib/api';

export interface ResidentActionsProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

type Mode = 'idle' | 'reopen';

const REASON_MAX = 1000;

function messageFor(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return 'This changed, please check again';
    return err.message;
  }
  return fallback;
}

/** Shows confirm / reopen actions to the reporter only. */
export function ResidentActions({ incident, onChanged }: ResidentActionsProps) {
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>('idle');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!incident.isReporter) return null;

  const canConfirmOrReopen = incident.status === 'awaiting_confirmation';
  const canReopenClosed = incident.status === 'closed_unverified';
  if (!canConfirmOrReopen && !canReopenClosed) return null;

  async function send(action: 'confirm' | 'reopen') {
    if (busy) return;
    const trimmed = reason.trim();
    if (action === 'reopen' && trimmed.length === 0) {
      setError('Give a reason.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await api<IncidentDTO>(`/api/resolution/incidents/${incident.id}/${action}`, {
        method: 'POST',
        body:
          action === 'reopen'
            ? { version: incident.version, reason: trimmed }
            : { version: incident.version },
      });
      setBusy(false);
      setMode('idle');
      setReason('');
      onChanged();
    } catch (err) {
      setBusy(false);
      const status = err instanceof ApiError ? err.status : 0;
      setError(messageFor(err, 'Could not send this. Try again.'));
      if (status === 409) onChanged();
    }
  }

  return (
    <div className="card">
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 8px' }}>Is it fixed?</h2>

      {canConfirmOrReopen ? (
        <p className="muted" style={{ margin: '0 0 8px' }}>
          The worker marked this done. If you do not answer in 48 hours, it closes as NOT
          verified.
        </p>
      ) : (
        <p className="muted" style={{ margin: '0 0 8px' }}>
          This closed without your confirmation. You can reopen it within 7 days of closing.
        </p>
      )}

      {error ? (
        <p id="reopen-error" className="error" role="alert" style={{ margin: '0 0 8px' }}>
          {error}
        </p>
      ) : null}

      {mode === 'reopen' ? (
        <div>
          <label htmlFor="reopen-reason">
            <strong>What is still wrong?</strong> (required)
          </label>
          <textarea
            id="reopen-reason"
            name="reopen-reason"
            className="field"
            style={{ minHeight: 88 }}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={busy}
            aria-describedby={error ? 'reopen-error' : undefined}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: '1 1 160px', minHeight: 44 }}
              onClick={() => void send('reopen')}
              disabled={busy}
            >
              {busy ? 'Sending…' : 'Send reopen'}
            </button>
            <button
              type="button"
              className="btn"
              style={{ flex: '1 1 100px', minHeight: 44 }}
              onClick={() => {
                setMode('idle');
                setError(null);
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : canConfirmOrReopen ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ flex: '1 1 160px', minHeight: 44 }}
            onClick={() => void send('confirm')}
            disabled={busy}
          >
            {busy ? 'Sending…' : "Yes, it's fixed"}
          </button>
          <button
            type="button"
            className="btn"
            style={{ flex: '1 1 160px', minHeight: 44 }}
            onClick={() => {
              setError(null);
              setMode('reopen');
            }}
            disabled={busy}
          >
            No, still a problem
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn"
          style={{ width: '100%', minHeight: 44 }}
          onClick={() => {
            setError(null);
            setMode('reopen');
          }}
          disabled={busy}
        >
          Reopen
        </button>
      )}
    </div>
  );
}

export default ResidentActions;
