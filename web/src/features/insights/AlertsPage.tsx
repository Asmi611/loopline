import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../../lib/api';

interface AlertIncidentItem {
  id: string;
  code: number;
  status: string;
  description: string;
  occurredAt: string;
}

interface AlertItem {
  id: string;
  kind: 'cluster' | 'severe';
  messName: string | null;
  meal: string | null;
  serviceDate: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  distinctReporterCount: number;
  status: 'open' | 'acknowledged' | 'resolved';
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  outcome: string | null;
  incidents: AlertIncidentItem[];
}

function formatIST(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export function AlertsPage() {
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ alerts: AlertItem[] }>('/insights/alerts');
      setAlerts(data.alerts);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          navigate('/login');
          return;
        }
        setError(err.message);
      } else {
        setError('Could not load alerts.');
      }
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAck(alertId: string) {
    if (busyId) return;
    setBusyId(alertId);
    setError(null);
    try {
      await api(`/insights/alerts/${alertId}/ack`, { method: 'POST' });
      await load();
    } catch (err) {
      if (err instanceof ApiError) setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleResolve(alertId: string) {
    if (busyId) return;
    const outcome = (outcomes[alertId] ?? '').trim();
    if (!outcome) {
      setError('Please enter an outcome before resolving.');
      return;
    }
    setBusyId(alertId);
    setError(null);
    try {
      await api(`/insights/alerts/${alertId}/resolve`, {
        method: 'POST',
        body: { outcome },
      });
      await load();
    } catch (err) {
      if (err instanceof ApiError) setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main className="page">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <h1 style={{ marginBottom: 4 }}>Meal &amp; Safety Alerts</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/staff" className="btn">
            Staff queue
          </Link>
          <Link to="/dashboard" className="btn">
            Dashboard
          </Link>
        </div>
      </div>
      <p className="muted">
        Alerts surface report patterns for human review. They are not automated safety verdicts.
      </p>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p className="muted">Loading alerts...</p>
      ) : alerts.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            No alerts right now.
          </p>
        </div>
      ) : (
        alerts.map((a) => (
          <article key={a.id} className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>
                {a.kind === 'cluster'
                  ? 'Multiple reports associated with this meal — review requested'
                  : 'Severe report received — immediate review requested'}
              </strong>
              <span className="badge">{a.status}</span>
            </div>

            <div className="muted" style={{ marginTop: 6, fontSize: '0.92rem' }}>
              {a.messName ? <span>Mess: {a.messName} · </span> : null}
              {a.meal ? <span>Meal: {a.meal} · </span> : null}
              <span>Distinct residents: {a.distinctReporterCount}</span>
            </div>
            <div className="muted" style={{ fontSize: '0.88rem', marginTop: 2 }}>
              Window (IST): {formatIST(a.windowStart)} – {formatIST(a.windowEnd)}
            </div>

            {a.incidents.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Linked incidents</div>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {a.incidents.map((inc) => (
                    <li key={inc.id}>
                      <Link to={`/incidents/${inc.id}`}>#{inc.code}</Link> ({inc.status}) — {inc.description}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {a.acknowledgedByName && (
              <div className="muted" style={{ marginTop: 8, fontSize: '0.88rem' }}>
                Acknowledged by {a.acknowledgedByName} at {formatIST(a.acknowledgedAt)}
              </div>
            )}

            {a.outcome && (
              <div style={{ marginTop: 8 }}>
                <strong>Outcome:</strong> {a.outcome}
              </div>
            )}

            {a.status !== 'resolved' && (
              <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                {a.status === 'open' && (
                  <div>
                    <button
                      type="button"
                      className="btn"
                      disabled={busyId === a.id}
                      onClick={() => handleAck(a.id)}
                    >
                      {busyId === a.id ? 'Saving...' : 'Acknowledge'}
                    </button>
                  </div>
                )}

                <label htmlFor={`outcome-${a.id}`}>Resolution outcome (required)</label>
                <input
                  id={`outcome-${a.id}`}
                  className="field"
                  style={{ marginBottom: 0 }}
                  placeholder="Describe the review action taken..."
                  value={outcomes[a.id] ?? ''}
                  onChange={(e) => setOutcomes((prev) => ({ ...prev, [a.id]: e.target.value }))}
                  disabled={busyId === a.id}
                />
                <div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busyId === a.id}
                    onClick={() => handleResolve(a.id)}
                  >
                    {busyId === a.id ? 'Resolving...' : 'Resolve'}
                  </button>
                </div>
              </div>
            )}
          </article>
        ))
      )}
    </main>
  );
}

export default AlertsPage;
