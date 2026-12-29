import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { EventDTO, IncidentDTO, Role } from '../../../../shared/contract';
import { ApiError, STUB_MODE } from '../../lib/api';
import { PhotoGallery } from '../attachments/PhotoGallery';
import { AffectedButton } from '../community/AffectedButton';
import { RepeatHistory } from '../insights/RepeatHistory';
import { ResidentActions } from '../resolution/ResidentActions';
import { StaffActions } from '../staff/StaffActions';
import { adminClose, fetchEvents, fetchIncident } from './api';
import {
  actionLabel,
  ageText,
  categoryLabel,
  formatKolkata,
  isClosed,
  isEscalated,
  isOverdue,
  locationLabel,
  mealLabel,
  nextStep,
  requestErrorMessage,
  severityLabel,
  statusClass,
  statusLabel,
  statusShort,
} from './labels';
import { viewerRole } from './role';
import { PROGRESS_STEPS, isVerified, progressNote, progressStep } from './progress';

type PageState = 'loading' | 'ready' | 'error' | 'notfound' | 'unauthorized' | 'forbidden';

type LoadKind = 'initial' | 'background';

const REFRESH_MS = 15000;
const REASON_MAX = 1000;

const ROW: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(72px, auto) minmax(0, 1fr)',
  gap: '4px 12px',
  margin: 0,
};

export function IncidentPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const notice =
    (routerLocation.state as { notice?: string } | null)?.notice ?? null;

  const [page, setPage] = useState<PageState>('loading');
  const [incident, setIncident] = useState<IncidentDTO | null>(null);
  const [events, setEvents] = useState<EventDTO[] | null>(null);
  const [timelineHidden, setTimelineHidden] = useState(false);
  const [role, setRole] = useState<Role | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const [forceOpen, setForceOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [forceBusy, setForceBusy] = useState(false);
  const [forceError, setForceError] = useState<string | null>(null);

  const idRef = useRef<string | null>(id ?? null);
  const tokenRef = useRef(0);
  const inflightRef = useRef<string | null>(null);
  const hasDataRef = useRef(false);

  const clearData = useCallback(() => {
    hasDataRef.current = false;
    setIncident(null);
    setEvents(null);
    setTimelineHidden(false);
    setRole(null);
  }, []);

  const load = useCallback(
    async (kind: LoadKind) => {
      const forId = id;
      if (!forId) return;
      // No overlapping requests for the same incident.
      if (inflightRef.current === forId) return;
      inflightRef.current = forId;

      const token = ++tokenRef.current;
      const current = () => token === tokenRef.current && idRef.current === forId;

      if (kind === 'initial') {
        setPage('loading');
        setErrorText(null);
        setWarning(null);
      }

      try {
        const [data, roleNow] = await Promise.all([fetchIncident(forId), viewerRole()]);

        // 404 or 403 on /events is normal for an unrelated resident: summary only.
        let eventList: EventDTO[] | null = null;
        let hidden = false;
        let timelineWarning: string | null = null;
        try {
          eventList = await fetchEvents(forId);
        } catch (err) {
          const status = err instanceof ApiError ? err.status : 0;
          if (status === 404 || status === 403) hidden = true;
          else timelineWarning = 'The timeline did not load.';
        }

        if (!current()) return;

        hasDataRef.current = true;
        setIncident(data);
        setRole(roleNow);
        if (timelineWarning === null) {
          setEvents(eventList);
          setTimelineHidden(hidden);
        }
        setWarning(timelineWarning);
        setErrorText(null);
        setPage('ready');
      } catch (err) {
        if (!current()) return;

        const status = err instanceof ApiError ? err.status : 0;
        if (status === 401 || status === 403 || status === 404) {
          // No session: go to the login page instead of a dead Retry button.
          // Stub mode keeps the local message.
          if (status === 401 && !STUB_MODE) {
            navigate('/login', { replace: true });
            return;
          }
          clearData();
          setWarning(null);
          setPage(status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'notfound');
          return;
        }

        const message = requestErrorMessage(err, 'Could not load this incident. Tap Retry.');
        if (kind === 'initial' || !hasDataRef.current) {
          clearData();
          setWarning(null);
          setErrorText(message);
          setPage('error');
        } else {
          // Network or server trouble: keep the old copy, warn quietly.
          setWarning('Could not refresh. Showing the last copy.');
        }
      } finally {
        if (inflightRef.current === forId) inflightRef.current = null;
      }
    },
    [clearData, id, navigate],
  );

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // First load, and a clean slate when the id changes.
  useEffect(() => {
    idRef.current = id ?? null;
    if (!id) {
      clearData();
      setPage('notfound');
      return;
    }
    clearData();
    setPage('loading');
    setErrorText(null);
    setWarning(null);
    setForceOpen(false);
    setReason('');
    setForceError(null);
    setForceBusy(false);
    void load('initial');
    return () => {
      // Replies for the old id are dropped.
      tokenRef.current += 1;
      inflightRef.current = null;
    };
  }, [clearData, id, load]);

  // Reload every 15 s, but only while the tab is visible.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      void loadRef.current('background');
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const onChanged = useCallback(() => {
    void loadRef.current('background');
  }, []);

  async function onForceClose() {
    if (!incident || forceBusy) return;
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      setForceError('Give a reason.');
      return;
    }

    setForceBusy(true);
    setForceError(null);
    try {
      await adminClose(incident.id, { reason: trimmed, version: incident.version });
      setForceBusy(false);
      setForceOpen(false);
      setReason('');
      void loadRef.current('background');
    } catch (err) {
      setForceBusy(false);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 409) {
        setForceError('This changed, please check again');
        void loadRef.current('background');
        return;
      }
      if (status === 403) {
        setForceError('Only admins can force close an incident.');
        return;
      }
      setForceError(requestErrorMessage(err, 'Could not force close. Try again.'));
    }
  }

  if (page === 'loading') {
    return (
      <main className="page">
        <p className="muted">Loading this incident…</p>
      </main>
    );
  }

  if (page === 'notfound') {
    return (
      <main className="page">
        <h1 className="page-title">Incident not found</h1>
        <p className="muted">The link may be old, or the incident does not exist.</p>
        <Link className="btn" to="/" style={{ display: 'inline-block', minHeight: 44 }}>
          My incidents
        </Link>
      </main>
    );
  }

  if (page === 'unauthorized' || page === 'forbidden') {
    return (
      <main className="page">
        <h1 className="page-title">Incident</h1>
        <p className="error" role="alert">
          {page === 'unauthorized'
            ? 'Choose a user / log in, then tap Retry.'
            : 'Your account cannot see this incident.'}
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {page === 'unauthorized' ? (
            <button
              type="button"
              className="btn"
              style={{ minHeight: 44 }}
              onClick={() => void load('initial')}
            >
              Retry
            </button>
          ) : null}
          <Link className="btn" to="/" style={{ display: 'inline-block', minHeight: 44 }}>
            My incidents
          </Link>
        </div>
      </main>
    );
  }

  if (page === 'error' || !incident) {
    return (
      <main className="page">
        <h1 className="page-title">Incident</h1>
        <p className="error" role="alert">
          {errorText ?? 'Could not load this incident. Tap Retry.'}
        </p>
        <button
          type="button"
          className="btn"
          style={{ minHeight: 44 }}
          onClick={() => void load('initial')}
        >
          Retry
        </button>
      </main>
    );
  }

  const overdue = isOverdue(incident);
  const escalated = isEscalated(incident);
  const canForceClose = role === 'admin' && !isClosed(incident.status);
  const supporters = incident.supporterCount;
  const step = progressStep(incident.status);
  const fill = step / (PROGRESS_STEPS.length - 1);
  const isStaff = role === 'warden' || role === 'admin';

  return (
    <main className="page">
      <p style={{ margin: '0 0 8px' }}>
        <Link className="back-link" to={isStaff ? '/staff' : '/'}>
          {isStaff ? '← Staff queue' : '← My incidents'}
        </Link>
      </p>

      {notice ? (
        <div className="card">
          <p style={{ margin: 0, overflowWrap: 'anywhere' }}>{notice}</p>
        </div>
      ) : null}

      {warning ? (
        <p className="muted" role="status" style={{ margin: '0 0 8px' }}>
          {warning}
        </p>
      ) : null}

      <div className="card">
        <h1 className="incident-head">
          #{incident.code} · {categoryLabel(incident.category)}
        </h1>
        <div className="badge-row">
          <span className={statusClass(incident.status)}>{statusLabel(incident.status)}</span>
          {escalated ? <span className="badge badge-danger">Escalated</span> : null}
          {overdue ? <span className="badge badge-danger">Overdue</span> : null}
        </div>
        <p className="next-step">
          <strong>Next step:</strong> {nextStep(incident.status)}
        </p>
      </div>

      <section className="card" aria-label="Progress">
        <div className="progress-rail">
          <div className="progress-track" aria-hidden="true">
            <span className="progress-fill" style={{ transform: `scaleX(${fill})` }} />
          </div>
          <ol className="progress-steps">
            {PROGRESS_STEPS.map((label, index) => {
              const state =
                index < step ? 'is-done' : index === step ? 'is-current' : 'is-todo';
              return (
                <li
                  key={label}
                  className={`progress-step ${state}`}
                  aria-current={index === step ? 'step' : undefined}
                >
                  <span className="progress-dot" aria-hidden="true" />
                  <span className="progress-label">{label}</span>
                </li>
              );
            })}
          </ol>
        </div>
        <p className="progress-note">{progressNote(incident.status)}</p>
        {isVerified(incident.status) ? (
          <div className="verified-stamp" role="img" aria-label="Verified">
            Verified
          </div>
        ) : null}
      </section>

      <div className="card">
        <p style={{ margin: '0 0 12px', overflowWrap: 'anywhere' }}>
          {incident.description || 'No description visible.'}
        </p>
        <div style={ROW}>
          <span className="muted">Location</span>
          <span style={{ overflowWrap: 'anywhere' }}>{locationLabel(incident)}</span>

          <span className="muted">Severity</span>
          <span>{severityLabel(incident.severity)}</span>

          {incident.messName ? (
            <>
              <span className="muted">Mess</span>
              <span>{incident.messName}</span>
            </>
          ) : null}

          {incident.meal ? (
            <>
              <span className="muted">Meal</span>
              <span>{mealLabel(incident.meal)}</span>
            </>
          ) : null}

          <span className="muted">Owner</span>
          <span style={{ overflowWrap: 'anywhere' }}>{incident.ownerName ?? 'No owner yet'}</span>

          <span className="muted">Worker</span>
          <span style={{ overflowWrap: 'anywhere' }}>{incident.workerName ?? 'No worker assigned'}</span>

          <span className="muted">Due</span>
          <span style={{ overflowWrap: 'anywhere' }}>
            {incident.dueAt ? formatKolkata(incident.dueAt) : 'No due time'}
            {overdue ? ' · late' : ''}
          </span>

          <span className="muted">Supporters</span>
          <span>
            {supporters} {supporters === 1 ? 'resident' : 'residents'}
          </span>

          <span className="muted">Reported</span>
          <span style={{ overflowWrap: 'anywhere' }}>
            {formatKolkata(incident.createdAt)} · {ageText(incident.createdAt)}
          </span>
        </div>
      </div>

      <div style={{ marginBottom: 12 }}>
        <AffectedButton incident={incident} onChanged={onChanged} />
      </div>

      <div style={{ marginBottom: 12 }}>
        <PhotoGallery incidentId={incident.id} />
      </div>

      <div style={{ marginBottom: 12 }}>
        <ResidentActions incident={incident} onChanged={onChanged} />
      </div>

      <div style={{ marginBottom: 12 }}>
        <StaffActions incident={incident} onChanged={onChanged} />
      </div>

      <div style={{ marginBottom: 12 }}>
        <RepeatHistory
          locationId={incident.locationId ?? undefined}
          messId={incident.messId ?? undefined}
          category={incident.category}
        />
      </div>

      {canForceClose ? (
        <div className="card" style={{ borderColor: 'var(--danger)' }}>
          <h2 className="card-title">Admin override</h2>

          {forceOpen ? (
            <div>
              <p className="muted" style={{ margin: '0 0 8px' }}>
                Force close marks this incident closed without a resident confirmation. The reason
                is saved in the timeline.
              </p>
              <label htmlFor="force-reason">
                <strong>Reason</strong> (required)
              </label>
              <textarea
                id="force-reason"
                name="force-reason"
                className="field"
                style={{ minHeight: 88 }}
                maxLength={REASON_MAX}
                value={reason}
                aria-describedby={forceError ? 'force-error' : undefined}
                onChange={(event) => setReason(event.target.value)}
                disabled={forceBusy}
              />
              {forceError ? (
                <p className="error" id="force-error" role="alert" style={{ margin: '0 0 8px' }}>
                  {forceError}
                </p>
              ) : null}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: '1 1 160px', minHeight: 44 }}
                  onClick={() => void onForceClose()}
                  disabled={forceBusy}
                >
                  {forceBusy ? 'Sending…' : 'Send force close'}
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ flex: '1 1 100px', minHeight: 44 }}
                  onClick={() => {
                    setForceOpen(false);
                    setForceError(null);
                  }}
                  disabled={forceBusy}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div>
              {forceError ? (
                <p className="error" role="alert" style={{ margin: '0 0 8px' }}>
                  {forceError}
                </p>
              ) : null}
              <button
                type="button"
                className="btn"
                style={{ width: '100%', minHeight: 44 }}
                onClick={() => {
                  setForceError(null);
                  setForceOpen(true);
                }}
              >
                Force close
              </button>
            </div>
          )}
        </div>
      ) : null}

      <section className="card">
        <h2 className="card-title">Timeline</h2>
        {timelineHidden ? (
          <p className="muted" style={{ margin: 0 }}>
            You can see the summary of this incident. The activity is for the reporter, supporters
            and staff.
          </p>
        ) : events === null ? (
          <p className="muted" style={{ margin: 0 }}>
            Loading the timeline…
          </p>
        ) : events.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No activity yet.
          </p>
        ) : (
          <ol className="timeline">
            {events.map((event, index) => (
              <li
                key={event.id}
                className="timeline-item"
                style={{ '--i': Math.min(index, 6) } as React.CSSProperties}
              >
                <div className="timeline-head">
                  <strong className="timeline-actor">{event.actorLabel}</strong>
                  <span className="timeline-time">{formatKolkata(event.createdAt)}</span>
                </div>
                <p className="timeline-action">
                  {actionLabel(event.action)}
                  {event.oldState || event.newState
                    ? `: ${event.oldState ? statusShort(event.oldState) : '—'} → ${
                        event.newState ? statusShort(event.newState) : '—'
                      }`
                    : ''}
                </p>
                {event.reason ? (
                  <p className="timeline-reason">Reason: {event.reason}</p>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}

export default IncidentPage;
