import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { IncidentDTO } from '../../../../shared/contract';
import { ApiError, STUB_MODE } from '../../lib/api';
import { fetchMine } from './api';
import { ageText, categoryLabel, locationLabel, requestErrorMessage, statusLabel } from './labels';

type PageState = 'loading' | 'ready' | 'error' | 'unauthorized' | 'forbidden';

const REPORT_BUTTON: React.CSSProperties = {
  display: 'block',
  width: '100%',
  minHeight: 48,
  textAlign: 'center',
  textDecoration: 'none',
  lineHeight: '26px',
};

function ReportButton({ label = 'Report an issue' }: { label?: string }) {
  return (
    <Link className="btn btn-primary" to="/report" style={REPORT_BUTTON}>
      {label}
    </Link>
  );
}

export function MyIncidentsPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<PageState>('loading');
  const [incidents, setIncidents] = useState<IncidentDTO[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setState('loading');
    setErrorText(null);
    fetchMine()
      .then((data) => {
        if (!live) return;
        setIncidents(data);
        setState('ready');
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (err instanceof ApiError && err.status === 401) {
          // Stub mode shows the user switcher on this page; keep the message.
          if (STUB_MODE) {
            setState('unauthorized');
            return;
          }
          navigate('/login', { replace: true });
          return;
        }
        if (err instanceof ApiError && err.status === 403) {
          setState('forbidden');
          return;
        }
        setErrorText(requestErrorMessage(err, 'Could not load your incidents. Tap Retry.'));
        setState('error');
      });
    return () => {
      live = false;
    };
  }, [attempt, navigate]);

  function retry() {
    setAttempt((value) => value + 1);
  }

  return (
    <main className="page">
      <h1>My incidents</h1>

      {state === 'loading' ? <p className="muted">Loading your incidents…</p> : null}

      {state === 'unauthorized' ? (
        <div className="card">
          <p className="error" role="alert" style={{ margin: '0 0 12px' }}>
            Choose a user / log in, then tap Retry.
          </p>
          <button type="button" className="btn" style={{ minHeight: 44 }} onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}

      {state === 'forbidden' ? (
        <div className="card">
          <p style={{ margin: '0 0 12px' }}>
            This page shows the incidents of one resident. Your account is a staff account.
          </p>
          <Link className="btn btn-primary" to="/staff" style={{ ...REPORT_BUTTON, minHeight: 44 }}>
            Open the staff queue
          </Link>
        </div>
      ) : null}

      {state === 'error' ? (
        <div className="card">
          <p className="error" role="alert" style={{ margin: '0 0 12px' }}>
            {errorText}
          </p>
          <button type="button" className="btn" style={{ minHeight: 44 }} onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}

      {state === 'ready' ? (
        <>
          <ReportButton />

          {incidents.length === 0 ? (
            <div className="card" style={{ marginTop: 12 }}>
              <p style={{ margin: '0 0 4px' }}>
                <strong>You have no incidents yet.</strong>
              </p>
              <p className="muted" style={{ margin: '0 0 12px' }}>
                A hostel or mess problem you report or join shows up here.
              </p>
              <ReportButton label="Report your first issue" />
            </div>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
              {incidents.map((incident) => (
                <li key={incident.id}>
                  <Link
                    className="card"
                    to={`/incidents/${incident.id}`}
                    style={{
                      display: 'block',
                      color: 'inherit',
                      textDecoration: 'none',
                      minHeight: 44,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                      }}
                    >
                      <strong style={{ overflowWrap: 'anywhere' }}>
                        #{incident.code} · {categoryLabel(incident.category)}
                      </strong>
                      <span className="badge">{statusLabel(incident.status)}</span>
                    </div>
                    <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.9rem' }}>
                      {locationLabel(incident)} · reported {ageText(incident.createdAt)}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </main>
  );
}
