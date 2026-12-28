import { useState } from 'react';
import type { IncidentDTO } from '../../../../shared/contract';
import { ApiError, api } from '../../lib/api';

export interface AffectedButtonProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

const CLOSED_STATUSES = ['verified_closed', 'closed_unverified'];

function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'This incident was not found.';
    return err.message;
  }
  return 'Could not add your support. Try again.';
}

/** "I'm affected too" button. One tap per resident; repeats do not add a count. */
export function AffectedButton({ incident, onChanged }: AffectedButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (CLOSED_STATUSES.includes(incident.status)) return null;

  const count = incident.supporterCount;
  const countText = `${count} ${count === 1 ? 'resident is' : 'residents are'} affected`;
  const disabled = busy || incident.isReporter || incident.isSupporter;

  async function send() {
    if (disabled) return;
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

      <button
        type="button"
        className="btn btn-primary"
        style={{ width: '100%', minHeight: 44 }}
        onClick={() => void send()}
        disabled={disabled}
      >
        {busy ? 'Adding…' : incident.isSupporter ? 'You are affected too' : "I'm affected too"}
      </button>
    </div>
  );
}

export default AffectedButton;
