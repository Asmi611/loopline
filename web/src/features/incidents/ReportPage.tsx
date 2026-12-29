import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, STUB_MODE } from '../../lib/api';
import { PhotoUploader } from '../attachments/PhotoUploader';
import { uploadFiles } from '../attachments/uploadFiles';
import { SimilarIssues } from '../community/SimilarIssues';
import { fetchMeta, postIncident } from './api';
import type { CreateIncidentBody, MetaLocation, MetaResponse } from './api';
import { resolveKey } from './idempotency';
import type { FormKey } from './idempotency';

const CATEGORIES: { value: string; label: string }[] = [
  { value: 'plumbing', label: 'Plumbing' },
  { value: 'electrical', label: 'Electrical' },
  { value: 'internet', label: 'Internet' },
  { value: 'cleanliness', label: 'Cleanliness' },
  { value: 'furniture', label: 'Furniture' },
  { value: 'food', label: 'Food' },
  { value: 'safety', label: 'Safety' },
  { value: 'other', label: 'Other' },
];

const SEVERITIES: { value: string; label: string; help: string }[] = [
  { value: 'low', label: 'Low', help: 'Small problem. Nothing is broken or unsafe.' },
  { value: 'medium', label: 'Medium', help: 'Should be fixed soon, but you can live with it.' },
  { value: 'high', label: 'High', help: 'Hard to live with. Fix it today.' },
  { value: 'severe', label: 'Severe', help: 'Immediate danger or illness.' },
];

const MEALS: { value: string; label: string }[] = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'snacks', label: 'Snacks' },
  { value: 'dinner', label: 'Dinner' },
];

const NO_LOCATION = 'none';
const DESCRIPTION_MIN = 5;
const DESCRIPTION_MAX = 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const TAP_BUTTONS: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 8,
  margin: '4px 0 0',
};

const GROUP: React.CSSProperties = {
  border: 0,
  padding: 0,
  margin: '0 0 16px',
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local date-time for <input type="datetime-local">, no time zone shift. */
function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function locationLabel(location: MetaLocation): string {
  return [location.block, location.floor, location.room].filter(Boolean).join(' · ');
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p className="error" id={id} role="alert" style={{ margin: '4px 0 8px', padding: '6px 10px' }}>
      {message}
    </p>
  );
}

function messageFor(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Choose a user / log in, then tap Retry.';
    if (err.status === 403) return 'Only residents can report.';
    if (err.code === 'NETWORK_ERROR') {
      return 'Could not reach the server. Check the connection, then tap Retry.';
    }
    if (err.status === 422) return `The server rejected the report: ${err.message}`;
    return err.message;
  }
  return fallback;
}

export function ReportPage() {
  const navigate = useNavigate();

  const [category, setCategory] = useState('');
  const [severity, setSeverity] = useState('');
  const [description, setDescription] = useState('');
  const [locationId, setLocationId] = useState(NO_LOCATION);
  const [messId, setMessId] = useState('');
  const [meal, setMeal] = useState('');
  const [occurredLocal, setOccurredLocal] = useState(() => toLocalInputValue(new Date()));
  const [files, setFiles] = useState<File[]>([]);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [metaState, setMetaState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaAttempt, setMetaAttempt] = useState(0);

  const formKey = useRef<FormKey | null>(null);

  useEffect(() => {
    let live = true;
    setMetaState('loading');
    setMetaError(null);
    fetchMeta()
      .then((data) => {
        if (!live) return;
        setMeta(data);
        setMetaState('ready');
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (!STUB_MODE && err instanceof ApiError && err.status === 401) {
          navigate('/login', { replace: true });
          return;
        }
        setMetaState('error');
        setMetaError(messageFor(err, 'Could not load locations. Tap Retry.'));
      });
    return () => {
      live = false;
    };
  }, [metaAttempt, navigate]);

  const isFood = category === 'food';

  function chooseCategory(value: string) {
    setCategory(value);
    // Food reports need a time. Default to now.
    if (value === 'food' && occurredLocal.trim() === '') {
      setOccurredLocal(toLocalInputValue(new Date()));
    }
    setErrors((prev) => ({ ...prev, category: '' }));
  }

  function validate(): Record<string, string> {
    const next: Record<string, string> = {};

    if (!category) next.category = 'Choose a category.';
    if (!severity) next.severity = 'Choose a severity.';

    const length = description.trim().length;
    if (length < DESCRIPTION_MIN) next.description = 'Add at least 5 characters.';
    else if (length > DESCRIPTION_MAX) next.description = 'Use 1000 characters or fewer.';

    if (isFood) {
      if (!messId) next.messId = 'Choose a mess.';
      if (!meal) next.meal = 'Choose a meal.';

      const when = Date.parse(occurredLocal);
      if (!occurredLocal.trim() || Number.isNaN(when)) {
        next.occurredAt = 'Choose the date and time.';
      } else if (when > Date.now()) {
        next.occurredAt = 'The time cannot be in the future.';
      } else if (when < Date.now() - SEVEN_DAYS_MS) {
        next.occurredAt = 'The time cannot be more than 7 days ago.';
      }
    }

    return next;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    setAttempted(true);
    const found = validate();
    setErrors(found);
    setSubmitError(null);
    if (Object.keys(found).length > 0) return;

    const body: CreateIncidentBody = {
      category,
      severity,
      description: description.trim(),
    };
    if (locationId !== NO_LOCATION) body.locationId = locationId;
    // Other categories never send a mess, a meal or an occurredAt, even if
    // those fields were filled before the user switched category.
    if (isFood) {
      body.messId = messId;
      body.meal = meal;
      body.occurredAt = new Date(occurredLocal).toISOString();
    }

    const fingerprint = JSON.stringify([
      body.category,
      body.severity,
      body.description,
      body.locationId ?? '',
      body.messId ?? '',
      body.meal ?? '',
      body.occurredAt ?? '',
      files.map((file) => `${file.name}:${file.size}`),
    ]);
    formKey.current = resolveKey(formKey.current, fingerprint);

    setBusy(true);
    try {
      const created = await postIncident(body, formKey.current.key);

      let photoNote: string | null = null;
      if (files.length > 0) {
        try {
          await uploadFiles(created.id, files);
        } catch {
          photoNote = 'Report saved, photo failed';
        }
      }

      if (photoNote) {
        navigate(`/incidents/${created.id}`, { state: { notice: photoNote } });
      } else {
        navigate(`/incidents/${created.id}`);
      }
    } catch (err) {
      setBusy(false);
      if (!STUB_MODE && err instanceof ApiError && err.status === 401) {
        navigate('/login', { replace: true });
        return;
      }
      setSubmitError(messageFor(err, 'Something went wrong. Tap Retry.'));
    }
  }

  const severityHelp = SEVERITIES.find((item) => item.value === severity)?.help;

  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <h1 className="page-title">Report an issue</h1>

      <div className="card notice-emergency" role="note">
        <strong>Loopline is not an emergency service.</strong>
        <p style={{ margin: '4px 0 0' }}>
          For medical or fire emergencies call campus emergency services.
        </p>
      </div>

      <form onSubmit={onSubmit} noValidate>
        <fieldset style={GROUP}>
          <legend>
            <strong>Category</strong> (required)
          </legend>
          <div style={TAP_BUTTONS}>
            {CATEGORIES.map((item) => {
              const active = category === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  className={`choice-btn ${active ? 'btn btn-primary' : 'btn'}`}
                  aria-pressed={active}
                  style={{ minHeight: 44 }}
                  onClick={() => chooseCategory(item.value)}
                >
                  {item.label}
                  <span className="choice-check" aria-hidden="true">
                    <svg viewBox="0 0 16 16" focusable="false">
                      <path pathLength={1} d="M3.5 8.5l3 3 6-6" />
                    </svg>
                  </span>
                </button>
              );
            })}
          </div>
          <FieldError id="category-error" message={errors.category} />
        </fieldset>

        <label htmlFor="location" className="field-label">
          <strong>Location</strong> (optional)
        </label>
        {metaState === 'loading' ? (
          <p className="muted">Loading locations…</p>
        ) : metaState === 'error' ? (
          <div>
            <p className="muted">Locations did not load.</p>
            <FieldError id="meta-error" message={metaError ?? undefined} />
            <button
              type="button"
              className="btn"
              style={{ minHeight: 44, marginBottom: 12 }}
              onClick={() => setMetaAttempt((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        ) : null}
        <select
          id="location"
          name="location"
          className="field"
          value={locationId}
          onChange={(event) => setLocationId(event.target.value)}
          disabled={metaState !== 'ready'}
        >
          <option value={NO_LOCATION}>Not sure / not listed</option>
          {(meta?.locations ?? []).map((location) => (
            <option key={location.id} value={location.id}>
              {locationLabel(location)}
            </option>
          ))}
        </select>

        {isFood ? (
          <fieldset className="food-reveal" style={GROUP}>
            <legend>
              <strong>Food details</strong>
            </legend>

            <label htmlFor="mess" className="field-label">
              <strong>Mess</strong> (required)
            </label>
            <select
              id="mess"
              name="mess"
              className="field"
              value={messId}
              aria-describedby={errors.messId ? 'mess-error' : undefined}
              onChange={(event) => setMessId(event.target.value)}
              disabled={metaState !== 'ready'}
            >
              <option value="">Choose a mess</option>
              {(meta?.messes ?? []).map((mess) => (
                <option key={mess.id} value={mess.id}>
                  {mess.name}
                </option>
              ))}
            </select>
            <FieldError id="mess-error" message={errors.messId} />

            <p style={{ margin: '0 0 4px' }}>
              <strong>Meal</strong> (required)
            </p>
            <div style={TAP_BUTTONS}>
              {MEALS.map((item) => {
                const active = meal === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`choice-btn ${active ? 'btn btn-primary' : 'btn'}`}
                    aria-pressed={active}
                    style={{ minHeight: 44 }}
                    onClick={() => {
                      setMeal(item.value);
                      setErrors((prev) => ({ ...prev, meal: '' }));
                    }}
                  >
                    {item.label}
                    <span className="choice-check" aria-hidden="true">
                      <svg viewBox="0 0 16 16" focusable="false">
                        <path pathLength={1} d="M3.5 8.5l3 3 6-6" />
                      </svg>
                    </span>
                  </button>
                );
              })}
            </div>
            <FieldError id="meal-error" message={errors.meal} />

            <label htmlFor="occurredAt" className="field-label" style={{ marginTop: 12 }}>
              <strong>Date and time</strong> (required)
            </label>
            <input
              id="occurredAt"
              name="occurredAt"
              type="datetime-local"
              className="field"
              style={{ minHeight: 44 }}
              value={occurredLocal}
              aria-describedby={errors.occurredAt ? 'occurredAt-error' : undefined}
              onChange={(event) => setOccurredLocal(event.target.value)}
            />
            <FieldError id="occurredAt-error" message={errors.occurredAt} />
          </fieldset>
        ) : null}

        <fieldset style={GROUP}>
          <legend>
            <strong>Severity</strong> (required)
          </legend>
          <div style={TAP_BUTTONS}>
            {SEVERITIES.map((item) => {
              const active = severity === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  className={`choice-btn ${active ? 'btn btn-primary' : 'btn'}`}
                  aria-pressed={active}
                  style={{ minHeight: 44 }}
                  onClick={() => {
                    setSeverity(item.value);
                    setErrors((prev) => ({ ...prev, severity: '' }));
                  }}
                >
                  {item.label}
                  <span className="choice-check" aria-hidden="true">
                    <svg viewBox="0 0 16 16" focusable="false">
                      <path pathLength={1} d="M3.5 8.5l3 3 6-6" />
                    </svg>
                  </span>
                </button>
              );
            })}
          </div>
          <FieldError id="severity-error" message={errors.severity} />
          <p className="muted" style={{ margin: '8px 0 0' }}>
            {severityHelp ?? 'Severe means immediate danger or illness.'}
          </p>
        </fieldset>

        <label htmlFor="description" className="field-label">
          <strong>Description</strong> (required)
        </label>
        <textarea
          id="description"
          name="description"
          className="field"
          style={{ minHeight: 120 }}
          value={description}
          maxLength={DESCRIPTION_MAX}
          aria-describedby={errors.description ? 'description-error' : 'description-help'}
          onChange={(event) => setDescription(event.target.value)}
        />
        <p className="muted" id="description-help" style={{ margin: '0 0 4px' }}>
          {description.trim().length} / {DESCRIPTION_MAX} characters. Use 5 to 1000.
        </p>
        <FieldError id="description-error" message={errors.description} />

        {category ? (
          <div style={{ marginBottom: 16 }}>
            <SimilarIssues
              category={category}
              locationId={locationId === NO_LOCATION ? undefined : locationId}
              messId={isFood && messId ? messId : undefined}
              meal={isFood && meal ? meal : undefined}
            />
          </div>
        ) : null}

        <div style={{ marginBottom: 16 }}>
          <PhotoUploader onChange={setFiles} />
        </div>

        <div className="card">
          <p style={{ margin: 0 }}>
            Other residents and workers cannot see your name. Wardens and admins can.
          </p>
        </div>

        {submitError ? (
          <p className="error" role="alert">
            {submitError}
          </p>
        ) : null}

        <button
          type="submit"
          className={`btn btn-primary${busy ? ' is-sending' : ''}`}
          style={{ width: '100%', minHeight: 48 }}
          disabled={busy}
        >
          {busy ? <span className="btn-spinner" aria-hidden="true" /> : null}
          {busy ? 'Sending…' : attempted && submitError ? 'Retry' : 'Submit report'}
        </button>
      </form>
    </main>
  );
}
