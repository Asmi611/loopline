import { useEffect, useRef, useState } from 'react';
import type { IncidentDTO, Role } from '../../../../shared/contract';
import { ApiError } from '../../lib/api';
import {
  acknowledgeIncident,
  assignIncident,
  getViewerRole,
  revokeWorkerLink,
  updateStaffStatus,
} from './api';
import type { DuePreset } from './logic';
import {
  DUE_PRESETS,
  buildWhatsAppUrl,
  canUseStaffActions,
  legalActions,
  primaryStaffAction,
  resolveDateIso,
  resolveDueAtIso,
  shouldShowIssuedLink,
  staffErrorMessage,
} from './logic';
import './staff.css';

export interface StaffActionsProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

type OpenForm = 'assign' | 'need_part' | null;

interface IssuedLink {
  incidentId: string;
  code: number;
  url: string;
  dueAt: string | null;
}

const CONFLICT_TEXT =
  'This incident changed before your update saved. Latest details have been reloaded — please review and try again.';

export function StaffActions({ incident, onChanged }: StaffActionsProps) {
  const [role, setRole] = useState<Role | null>(null);
  const [roleReady, setRoleReady] = useState(false);

  const [openForm, setOpenForm] = useState<OpenForm>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const busyRef = useRef(false);

  const [errorText, setErrorText] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);

  // Assign form state
  const [workerName, setWorkerName] = useState('');
  const [duePreset, setDuePreset] = useState<DuePreset>('24h');
  const [customDue, setCustomDue] = useState('');

  // Need part form state
  const [partReason, setPartReason] = useState('');
  const [reviewAt, setReviewAt] = useState('');

  // One-time worker link kept in memory only (never persisted or logged).
  const [issuedLink, setIssuedLink] = useState<IssuedLink | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getViewerRole().then((resolved) => {
      if (!active) return;
      setRole(resolved);
      setRoleReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Reset form/link state only when switching to a different incident ID.
  // onChanged() reloads the same incident.id, so issuedLink stays visible.
  useEffect(() => {
    setIssuedLink((prev) => (prev && prev.incidentId === incident.id ? prev : null));
    setOpenForm(null);
    setErrorText(null);
    setNoticeText(null);
    setCopyMessage(null);
    setWorkerName('');
    setCustomDue('');
    setDuePreset('24h');
    setPartReason('');
    setReviewAt('');
  }, [incident.id]);

  if (!roleReady || !canUseStaffActions(role)) {
    return null;
  }

  const actions = legalActions(role, incident.status);
  const primary = primaryStaffAction(incident.status);
  const hasIssuedForThis = issuedLink !== null && issuedLink.incidentId === incident.id;
  const activeLink =
    hasIssuedForThis && shouldShowIssuedLink(incident.status) ? issuedLink : null;
  const showRevoke = incident.workerName !== null || hasIssuedForThis;
  const hasAnyAction =
    actions.acknowledge ||
    actions.assign ||
    actions.start ||
    actions.needPart ||
    actions.done ||
    showRevoke ||
    activeLink !== null;

  if (!hasAnyAction) {
    return null;
  }

  const busy = busyAction !== null;

  function handleActionError(err: unknown, fallback: string) {
    if (err instanceof ApiError && err.status === 409) {
      setErrorText(CONFLICT_TEXT);
      onChanged();
      return;
    }
    setErrorText(staffErrorMessage(err, fallback));
  }

  async function runAction(name: string, fn: () => Promise<void>, fallback: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyAction(name);
    setErrorText(null);
    setNoticeText(null);
    try {
      await fn();
    } catch (err) {
      handleActionError(err, fallback);
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  }

  function onAcknowledge() {
    void runAction(
      'acknowledge',
      async () => {
        await acknowledgeIncident(incident.id, incident.version);
        setNoticeText('Incident acknowledged.');
        onChanged();
      },
      'Could not acknowledge this incident.',
    );
  }

  function onAssignSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedWorker = workerName.trim();
    if (!trimmedWorker) {
      setErrorText('Enter a worker name.');
      return;
    }
    const due = resolveDueAtIso(duePreset, customDue);
    if ('error' in due) {
      setErrorText(due.error);
      return;
    }

    void runAction(
      'assign',
      async () => {
        const result = await assignIncident(incident.id, {
          version: incident.version,
          workerName: trimmedWorker,
          dueAt: due.iso,
        });
        setIssuedLink({
          incidentId: incident.id,
          code: result.incident.code,
          url: result.workerUrl,
          dueAt: result.incident.dueAt,
        });
        setCopyMessage(null);
        setOpenForm(null);
        setWorkerName('');
        setCustomDue('');
        setNoticeText('Worker assigned. Share the one-time link above.');
        onChanged();
      },
      'Could not assign this incident.',
    );
  }

  function onSimpleStatus(action: 'start' | 'done', doneText: string) {
    void runAction(
      action,
      async () => {
        await updateStaffStatus(incident.id, { version: incident.version, action });
        if (action === 'done') {
          setIssuedLink(null);
          setCopyMessage(null);
        }
        setOpenForm(null);
        setNoticeText(doneText);
        onChanged();
      },
      'Could not update status.',
    );
  }

  function onNeedPartSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedReason = partReason.trim();
    if (!trimmedReason) {
      setErrorText('Enter a reason for waiting.');
      return;
    }
    const review = resolveDateIso(reviewAt, 'review date');
    if ('error' in review) {
      setErrorText(review.error);
      return;
    }

    void runAction(
      'need_part',
      async () => {
        await updateStaffStatus(incident.id, {
          version: incident.version,
          action: 'need_part',
          reason: trimmedReason,
          reviewAt: review.iso,
        });
        setOpenForm(null);
        setPartReason('');
        setReviewAt('');
        setNoticeText('Marked as waiting for a part.');
        onChanged();
      },
      'Could not mark this incident as waiting.',
    );
  }

  function onRevokeLink() {
    void runAction(
      'revoke',
      async () => {
        const res = await revokeWorkerLink(incident.id);
        setIssuedLink(null);
        setCopyMessage(null);
        setNoticeText(
          res.revokedCount > 0 ? 'Worker link revoked.' : 'No active worker link was found.',
        );
        onChanged();
      },
      'Could not revoke the worker link.',
    );
  }

  async function onCopyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopyMessage('Copied.');
    } catch {
      setCopyMessage('Copy failed — select and copy the link manually.');
    }
  }

  return (
    <section className="card">
      <h2 className="staff-actions-title">Staff actions</h2>

      {activeLink ? (
        <div className="staff-link-box" role="region" aria-label="One-time worker link">
          <p>
            <strong>One-time worker link</strong>
          </p>
          <p className="muted" style={{ fontSize: '0.9rem' }}>
            Anyone with this link can update this one ticket. This link is shown once and is not
            saved.
          </p>
          <input
            type="text"
            className="field staff-link-url"
            value={activeLink.url}
            readOnly
            aria-label="Worker link URL"
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="staff-link-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void onCopyLink(activeLink.url)}
            >
              Copy
            </button>
            <a
              className="btn"
              href={buildWhatsAppUrl(activeLink.code, activeLink.url, activeLink.dueAt)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Share on WhatsApp
            </a>
          </div>
          {copyMessage ? (
            <p className="muted" role="status" style={{ margin: '8px 0 0', fontSize: '0.9rem' }}>
              {copyMessage}
            </p>
          ) : null}
        </div>
      ) : null}

      {noticeText ? (
        <p className="staff-notice" role="status">
          {noticeText}
        </p>
      ) : null}

      {errorText ? (
        <p className="error" role="alert">
          {errorText}
        </p>
      ) : null}

      <div className="staff-actions-row">
        {actions.acknowledge ? (
          <button
            type="button"
            className={primary === 'acknowledge' ? 'btn btn-primary' : 'btn'}
            disabled={busy}
            onClick={onAcknowledge}
          >
            {busyAction === 'acknowledge' ? 'Saving…' : 'Acknowledge'}
          </button>
        ) : null}

        {actions.assign ? (
          <button
            type="button"
            className={primary === 'assign' ? 'btn btn-primary' : 'btn'}
            disabled={busy}
            onClick={() => {
              setErrorText(null);
              setOpenForm(openForm === 'assign' ? null : 'assign');
            }}
          >
            {incident.workerName ? 'Reassign' : 'Assign'}
          </button>
        ) : null}

        {actions.start ? (
          <button
            type="button"
            className={primary === 'start' ? 'btn btn-primary' : 'btn'}
            disabled={busy}
            onClick={() => onSimpleStatus('start', 'Marked as in progress.')}
          >
            {busyAction === 'start' ? 'Saving…' : 'Start'}
          </button>
        ) : null}

        {actions.needPart ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setErrorText(null);
              setOpenForm(openForm === 'need_part' ? null : 'need_part');
            }}
          >
            Need part
          </button>
        ) : null}

        {actions.done ? (
          <button
            type="button"
            className={primary === 'done' ? 'btn btn-primary' : 'btn'}
            disabled={busy}
            onClick={() => onSimpleStatus('done', 'Marked done. Waiting for resident confirmation.')}
          >
            {busyAction === 'done' ? 'Saving…' : 'Done'}
          </button>
        ) : null}

        {showRevoke ? (
          <button
            type="button"
            className="btn staff-btn-danger"
            disabled={busy}
            onClick={onRevokeLink}
          >
            {busyAction === 'revoke' ? 'Revoking…' : 'Revoke link'}
          </button>
        ) : null}
      </div>

      {openForm === 'assign' && actions.assign ? (
        <form className="staff-form" onSubmit={onAssignSubmit}>
          {incident.workerName ? (
            <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>
              Reassigning revokes the previous worker link and creates a new one.
            </p>
          ) : null}

          <label htmlFor="staff-worker-name">Worker name</label>
          <input
            id="staff-worker-name"
            type="text"
            className="field"
            maxLength={120}
            value={workerName}
            disabled={busy}
            onChange={(e) => setWorkerName(e.target.value)}
            placeholder="e.g. Plumber Ravi"
          />

          <span style={{ display: 'block', marginBottom: 4, fontSize: '0.95rem' }}>Due time</span>
          <div className="staff-presets" role="group" aria-label="Due time presets">
            {DUE_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`staff-preset-btn${duePreset === preset.value ? ' is-active' : ''}`}
                disabled={busy}
                aria-pressed={duePreset === preset.value}
                onClick={() => setDuePreset(preset.value)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {duePreset === 'custom' ? (
            <>
              <label htmlFor="staff-due-custom">Custom due date &amp; time</label>
              <input
                id="staff-due-custom"
                type="datetime-local"
                className="field"
                value={customDue}
                disabled={busy}
                onChange={(e) => setCustomDue(e.target.value)}
              />
            </>
          ) : null}

          <div className="staff-actions-row" style={{ marginBottom: 0 }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busyAction === 'assign' ? 'Assigning…' : 'Confirm assign'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setOpenForm(null);
                setErrorText(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {openForm === 'need_part' && actions.needPart ? (
        <form className="staff-form" onSubmit={onNeedPartSubmit}>
          <label htmlFor="staff-part-reason">Reason</label>
          <textarea
            id="staff-part-reason"
            className="field"
            style={{ minHeight: 80 }}
            maxLength={1000}
            value={partReason}
            disabled={busy}
            onChange={(e) => setPartReason(e.target.value)}
            placeholder="What part or approval is awaited?"
          />

          <label htmlFor="staff-review-at">Review date &amp; time</label>
          <input
            id="staff-review-at"
            type="datetime-local"
            className="field"
            value={reviewAt}
            disabled={busy}
            onChange={(e) => setReviewAt(e.target.value)}
          />

          <div className="staff-actions-row" style={{ marginBottom: 0 }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busyAction === 'need_part' ? 'Saving…' : 'Save waiting status'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setOpenForm(null);
                setErrorText(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

export default StaffActions;
