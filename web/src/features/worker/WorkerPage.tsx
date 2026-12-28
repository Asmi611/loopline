import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import {
  fetchWorkerTask,
  readHashToken,
  sendWorkerAction,
  type WorkerActionBody,
  type WorkerTaskDTO,
} from './api';
import {
  INVALID_LINK_TEXT,
  NEED_PART_REASONS,
  buildNeedPartReason,
  defaultReviewDate,
  formatKolkata,
  formatLocation,
  legalWorkerActions,
  reviewDateToIso,
  workerCategoryLabel,
  workerSeverityLabel,
  workerStatusLabel,
} from './logic';
import './worker.css';

type BannerKind = 'success' | 'warn' | 'error';

interface BannerState {
  kind: BannerKind;
  text: string;
}

interface PendingRetry {
  body: WorkerActionBody;
  successText: string;
}

type OpenPanel = 'none' | 'need_part' | 'confirm_done';

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function PlayIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}

function WrenchIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14.7 6.3a4.5 4.5 0 0 0-5.9 5.9L4 17l3 3 4.8-4.8a4.5 4.5 0 0 0 5.9-5.9l-2.6 2.6-3-3z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

export function WorkerPage() {
  const [token, setToken] = useState<string>(() => readHashToken(window.location.hash));
  const [task, setTask] = useState<WorkerTaskDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeAction, setActiveAction] = useState<'start' | 'need_part' | 'done' | null>(null);
  const [panel, setPanel] = useState<OpenPanel>('none');
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [retryAction, setRetryAction] = useState<PendingRetry | null>(null);

  const [preset, setPreset] = useState<string>(NEED_PART_REASONS[0]);
  const [note, setNote] = useState('');
  const [reviewDate, setReviewDate] = useState<string>(() => defaultReviewDate());
  const [formError, setFormError] = useState<string | null>(null);

  const genRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const resetFormState = useCallback(() => {
    setPanel('none');
    setPreset(NEED_PART_REASONS[0]);
    setNote('');
    setReviewDate(defaultReviewDate());
    setFormError(null);
    setRetryAction(null);
  }, []);

  const loadTask = useCallback(
    async (
      currentToken: string,
      options: { keepTask?: boolean; conflictBanner?: string } = {},
    ) => {
      abortRef.current?.abort();
      const myGen = ++genRef.current;

      if (!currentToken) {
        setTask(null);
        setLoading(false);
        setInvalid(true);
        setLoadError(null);
        setBanner(null);
        resetFormState();
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;

      if (!options.keepTask) {
        setLoading(true);
        setInvalid(false);
        setLoadError(null);
        setBanner(null);
      }

      try {
        const nextTask = await fetchWorkerTask(currentToken, controller.signal);
        if (genRef.current !== myGen) return;
        setTask(nextTask);
        setInvalid(false);
        setLoadError(null);
        if (options.conflictBanner) {
          setBanner({ kind: 'warn', text: options.conflictBanner });
        }
      } catch (err) {
        if (isAbortError(err) || genRef.current !== myGen) return;
        if (err instanceof ApiError && err.status === 404) {
          setTask(null);
          setInvalid(true);
          setLoadError(null);
          setBanner(null);
          resetFormState();
        } else if (err instanceof ApiError && err.status === 429) {
          const message = 'Too many requests right now. Wait a moment and try again.';
          if (options.keepTask) setBanner({ kind: 'error', text: message });
          else setLoadError(message);
        } else {
          const message = 'Could not reach the server. Check your connection and try again.';
          if (options.keepTask) setBanner({ kind: 'error', text: message });
          else setLoadError(message);
        }
      } finally {
        if (genRef.current === myGen) {
          setLoading(false);
        }
      }
    },
    [resetFormState],
  );

  useEffect(() => {
    const onHashChange = () => {
      resetFormState();
      setTask(null);
      setBusy(false);
      setActiveAction(null);
      setToken(readHashToken(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [resetFormState]);

  useEffect(() => {
    void loadTask(token);
    return () => {
      abortRef.current?.abort();
    };
  }, [token, loadTask]);

  async function submitAction(body: WorkerActionBody, successText: string) {
    if (!token || busy) return;
    const myGen = ++genRef.current;
    setBusy(true);
    setActiveAction(body.action);
    setFormError(null);
    setBanner(null);
    setRetryAction(null);

    try {
      const updated = await sendWorkerAction(token, body);
      if (genRef.current !== myGen) return;
      setTask(updated);
      resetFormState();
      setBanner({ kind: 'success', text: successText });
    } catch (err) {
      if (isAbortError(err) || genRef.current !== myGen) return;
      if (err instanceof ApiError && err.status === 404) {
        setTask(null);
        setInvalid(true);
        setLoadError(null);
        setBanner(null);
        resetFormState();
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        const conflictText =
          err.code === 'BAD_STATE'
            ? 'That step is no longer available. We refreshed the task below.'
            : 'This task was just updated by someone else. We refreshed it below.';
        resetFormState();
        setBusy(false);
        setActiveAction(null);
        await loadTask(token, { keepTask: true, conflictBanner: conflictText });
        return;
      }
      if (err instanceof ApiError && err.status === 422) {
        if (body.action === 'need_part') setFormError(err.message);
        else setBanner({ kind: 'error', text: err.message });
        return;
      }
      if (err instanceof ApiError && err.status === 429) {
        setBanner({
          kind: 'error',
          text: 'Too many requests right now. Wait a moment and try again.',
        });
        setRetryAction({ body, successText });
        return;
      }
      setBanner({
        kind: 'error',
        text: 'Could not reach the server. Check your connection and try again.',
      });
      setRetryAction({ body, successText });
    } finally {
      if (genRef.current === myGen) {
        setBusy(false);
        setActiveAction(null);
      }
    }
  }

  function handleStart() {
    if (!task) return;
    void submitAction(
      { action: 'start', version: task.version },
      'Updated to In progress.',
    );
  }

  function handleNeedPartSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!task) return;

    const reasonResult = buildNeedPartReason(preset, note);
    if ('error' in reasonResult) {
      setFormError(reasonResult.error);
      return;
    }

    const dateResult = reviewDateToIso(reviewDate);
    if ('error' in dateResult) {
      setFormError(dateResult.error);
      return;
    }

    void submitAction(
      {
        action: 'need_part',
        version: task.version,
        reason: reasonResult.reason,
        reviewAt: dateResult.iso,
      },
      'Saved as Waiting for part.',
    );
  }

  function handleConfirmDone() {
    if (!task) return;
    void submitAction(
      { action: 'done', version: task.version },
      'Marked as done. The resident will confirm the fix.',
    );
  }

  if (loading) {
    return (
      <main className="worker-page">
        <div className="card" role="status" aria-live="polite">
          <h1 className="worker-state-title">Loading task…</h1>
          <p className="muted worker-state-text">Please wait a moment.</p>
        </div>
      </main>
    );
  }

  if (invalid) {
    return (
      <main className="worker-page">
        <div className="card" role="alert">
          <h1 className="worker-state-title">Link unavailable</h1>
          <p className="worker-state-text">{INVALID_LINK_TEXT}</p>
        </div>
      </main>
    );
  }

  if (loadError || !task) {
    return (
      <main className="worker-page">
        <div className="worker-banner worker-banner-error" role="alert">
          <p>{loadError ?? 'Could not load this task. Please try again.'}</p>
          <div className="worker-banner-action">
            <button
              type="button"
              className="worker-btn-secondary"
              onClick={() => void loadTask(token)}
            >
              Retry
            </button>
          </div>
        </div>
      </main>
    );
  }

  const actions = legalWorkerActions(task.status);
  const hasAnyAction = actions.start || actions.needPart || actions.done;

  return (
    <main className="worker-page">
      {banner && (
        <div
          className={`worker-banner worker-banner-${banner.kind}`}
          role={banner.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          <p>{banner.text}</p>
          {retryAction && (
            <div className="worker-banner-action">
              <button
                type="button"
                className="worker-btn-secondary"
                disabled={busy}
                onClick={() => void submitAction(retryAction.body, retryAction.successText)}
              >
                {busy ? 'Sending…' : 'Retry'}
              </button>
            </div>
          )}
        </div>
      )}

      <section className="card" aria-label="Assigned task">
        <div className="worker-top">
          <h1 className="worker-code">Ticket #{task.code}</h1>
          <div className="worker-badges">
            {(task.severity === 'high' || task.severity === 'severe') && (
              <span
                className={`badge ${
                  task.severity === 'severe' ? 'worker-badge-severe' : 'worker-badge-high'
                }`}
              >
                {workerSeverityLabel(task.severity)}
              </span>
            )}
            <span className="badge worker-badge-status">{workerStatusLabel(task.status)}</span>
          </div>
        </div>

        <p className="worker-description">{task.description}</p>

        <dl className="worker-meta">
          <div className="worker-meta-row">
            <dt>Category</dt>
            <dd>{workerCategoryLabel(task.category)}</dd>
          </div>
          <div className="worker-meta-row">
            <dt>Location</dt>
            <dd>{formatLocation(task.block, task.floor, task.room)}</dd>
          </div>
          <div className="worker-meta-row">
            <dt>Due</dt>
            <dd>{formatKolkata(task.due)}</dd>
          </div>
          <div className="worker-meta-row">
            <dt>Status</dt>
            <dd>{workerStatusLabel(task.status)}</dd>
          </div>
        </dl>
      </section>

      {!hasAnyAction ? (
        <section className="card" role="status">
          <p className="worker-state-text">
            {task.status === 'awaiting_confirmation'
              ? 'No more steps needed. The resident will confirm the fix.'
              : 'This ticket is closed. No more updates can be sent.'}
          </p>
        </section>
      ) : panel === 'need_part' && actions.needPart ? (
        <form className="worker-panel" onSubmit={handleNeedPartSubmit}>
          <h2 className="worker-panel-title">Need part</h2>

          <span className="worker-label">Reason</span>
          <div className="worker-presets" role="group" aria-label="Reason presets">
            {NEED_PART_REASONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`worker-preset-btn${preset === option ? ' is-selected' : ''}`}
                disabled={busy}
                aria-pressed={preset === option}
                onClick={() => {
                  setPreset(option);
                  setFormError(null);
                  setRetryAction(null);
                }}
              >
                {option}
              </button>
            ))}
          </div>

          <label className="worker-label" htmlFor="worker-part-note">
            {preset === 'Other' ? 'Details (required)' : 'Details (optional)'}
          </label>
          <textarea
            id="worker-part-note"
            className="field worker-textarea"
            maxLength={1000}
            value={note}
            disabled={busy}
            placeholder={
              preset === 'Other'
                ? 'Tell the warden what is needed'
                : 'Add any extra note (optional)'
            }
            onChange={(e) => {
              setNote(e.target.value);
              setFormError(null);
              setRetryAction(null);
            }}
          />

          <label className="worker-label" htmlFor="worker-review-date">
            Review date
          </label>
          <input
            id="worker-review-date"
            type="date"
            className="field"
            required
            value={reviewDate}
            disabled={busy}
            onChange={(e) => {
              setReviewDate(e.target.value);
              setFormError(null);
              setRetryAction(null);
            }}
          />

          {formError && (
            <div className="worker-banner worker-banner-error" role="alert">
              <p>{formError}</p>
            </div>
          )}

          <div className="worker-panel-buttons">
            <button type="submit" className="worker-action-btn worker-btn-part" disabled={busy}>
              <WrenchIcon />
              <span>{busy && activeAction === 'need_part' ? 'Sending…' : 'Save waiting'}</span>
            </button>
            <button
              type="button"
              className="worker-btn-secondary"
              disabled={busy}
              onClick={() => {
                setPanel('none');
                setFormError(null);
                setRetryAction(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : panel === 'confirm_done' && actions.done ? (
        <section className="worker-panel" aria-label="Confirm done">
          <h2 className="worker-panel-title">Mark ticket #{task.code} as done?</h2>
          <p className="worker-panel-text">The resident will be asked to confirm the fix.</p>
          <div className="worker-panel-buttons">
            <button
              type="button"
              className="worker-action-btn worker-btn-done"
              disabled={busy}
              onClick={handleConfirmDone}
            >
              <CheckIcon />
              <span>{busy && activeAction === 'done' ? 'Sending…' : 'Yes, mark done'}</span>
            </button>
            <button
              type="button"
              className="worker-btn-secondary"
              disabled={busy}
              onClick={() => {
                setPanel('none');
                setRetryAction(null);
              }}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : (
        <div className="worker-actions" aria-label="Update task status">
          {actions.start && (
            <button
              type="button"
              className="worker-action-btn worker-btn-start"
              disabled={busy}
              onClick={handleStart}
            >
              <PlayIcon />
              <span>{busy && activeAction === 'start' ? 'Sending…' : 'Started'}</span>
            </button>
          )}
          {actions.needPart && (
            <button
              type="button"
              className="worker-action-btn worker-btn-part"
              disabled={busy}
              onClick={() => {
                setFormError(null);
                setBanner(null);
                setRetryAction(null);
                setPanel('need_part');
              }}
            >
              <WrenchIcon />
              <span>Need part</span>
            </button>
          )}
          {actions.done && (
            <button
              type="button"
              className="worker-action-btn worker-btn-done"
              disabled={busy}
              onClick={() => {
                setBanner(null);
                setRetryAction(null);
                setPanel('confirm_done');
              }}
            >
              <CheckIcon />
              <span>Done</span>
            </button>
          )}
        </div>
      )}
    </main>
  );
}
