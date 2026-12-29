import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { IncidentDTO } from '../../../../shared/contract';
import { ApiError, STUB_MODE } from '../../lib/api';
import { fetchMine } from './api';
import {
  ageText,
  categoryLabel,
  locationLabel,
  requestErrorMessage,
  statusClass,
  statusLabel,
} from './labels';

type PageState = 'loading' | 'ready' | 'error' | 'unauthorized' | 'forbidden';

const REPORT_BUTTON: React.CSSProperties = {
  display: 'block',
  width: '100%',
  minHeight: 48,
  textAlign: 'center',
  textDecoration: 'none',
  lineHeight: 'normal',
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
      <h1 className="page-title">My incidents</h1>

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
          <button type="button" className="btn" onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}

      {state === 'ready' ? (
        <>
          <ReportButton />

          {incidents.length === 0 ? (
            <div className="card empty-state" style={{ marginTop: 12 }}>
              <svg
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 5h6l1 2h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h3l1-2Z" />
                <path d="M9 12h6M9 15h4" />
              </svg>
              <p style={{ margin: '0 0 4px' }}>
                <strong>You have no incidents yet.</strong>
              </p>
              <p className="muted" style={{ margin: '0 0 16px' }}>
                A hostel or mess problem you report or join shows up here.
              </p>
              <ReportButton label="Report your first issue" />
            </div>
          ) : (
            <ul className="incident-list">
              {incidents.map((incident) => (
                <li key={incident.id}>
                  <Link className="card incident-card" to={`/incidents/${incident.id}`}>
                    <div className="incident-card-top">
                      <strong className="incident-card-title">
                        #{incident.code} · {categoryLabel(incident.category)}
                      </strong>
                      <span className={statusClass(incident.status)}>
                        {statusLabel(incident.status)}
                      </span>
                    </div>
                    <p className="muted incident-card-meta">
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
