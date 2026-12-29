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
    <Link className="btn btn-primary report-cta" to="/report">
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
          navigate('/welcome', { replace: true });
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
          <section className="card welcome-hero">
            <svg
              className="welcome-hero-loop"
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 120 64"
              fill="none"
            >
              <path
                pathLength={1}
                d="M54 40C47 48 41 52 32 52C20 52 12 43 12 32S20 12 32 12C45 12 52 25 62 38C68 46 72 52 79 52C83 52 85 49 88 45L108 15"
              />
            </svg>
            <p className="welcome-hero-eyebrow">Loopline</p>
            <h2 className="welcome-hero-title">
              Report a hostel or mess issue. Follow it to a verified fix.
            </h2>
            <p className="welcome-hero-text muted">
              Every report gets an owner, a next step and an outcome.
            </p>
            <ReportButton label="Report an issue" />
          </section>

          {incidents.length === 0 ? (
            <div className="card empty-state">
              <svg
                className="empty-loop"
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 120 64"
                fill="none"
              >
                <path
                  pathLength={1}
                  d="M54 40C47 48 41 52 32 52C20 52 12 43 12 32S20 12 32 12C45 12 52 25 62 38C68 46 72 52 79 52C83 52 85 49 88 45L108 15"
                />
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
              {incidents.map((incident, index) => (
                <li
                  key={incident.id}
                  style={{ '--i': Math.min(index, 6) } as React.CSSProperties}
                >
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
