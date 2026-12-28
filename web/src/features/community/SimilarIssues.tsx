import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { IncidentDTO } from '../../../../shared/contract';
import { ApiError, api } from '../../lib/api';

export interface SimilarIssuesProps {
  category: string;
  locationId?: string;
  messId?: string;
  meal?: string;
}

const DEBOUNCE_MS = 300;

function statusText(status: string): string {
  return status.replace(/_/g, ' ');
}

function messageFor(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Could not add your support. Try again.';
}

/** Shows up to 5 recent, open incidents with the same category and area. */
export function SimilarIssues({ category, locationId, messId, meal }: SimilarIssuesProps) {
  const [items, setItems] = useState<IncidentDTO[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (locationId) query.set('locationId', locationId);
  if (messId) query.set('messId', messId);
  if (meal) query.set('meal', meal);
  const search = query.toString();

  useEffect(() => {
    if (!category) {
      setItems([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      api<IncidentDTO[]>(`/api/community/similar?${search}`)
        .then((list) => {
          if (!live) return;
          setItems(Array.isArray(list) ? list : []);
          setErrors({});
        })
        .catch(() => {
          if (!live) return;
          setItems([]);
        });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [category, search]);

  if (!category || items.length === 0) return null;

  async function support(item: IncidentDTO) {
    if (busyId || item.isSupporter || item.isReporter) return;
    setBusyId(item.id);
    setErrors((old) => {
      const next = { ...old };
      delete next[item.id];
      return next;
    });
    try {
      const res = await api<{ supporterCount: number }>(
        `/api/community/incidents/${item.id}/support`,
        { method: 'POST' },
      );
      setItems((old) =>
        old.map((it) =>
          it.id === item.id
            ? { ...it, supporterCount: res.supporterCount, isSupporter: true }
            : it,
        ),
      );
      setBusyId(null);
    } catch (err) {
      setErrors((old) => ({ ...old, [item.id]: messageFor(err) }));
      setBusyId(null);
    }
  }

  return (
    <div className="card">
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 8px' }}>Similar issues</h2>
      <p className="muted" style={{ margin: '0 0 8px' }}>
        Already reported? Tap "I'm affected too" instead of a new report. To read the full ticket,
        open it first.
      </p>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
        {items.map((item) => (
          <li key={item.id} style={{ marginBottom: 10 }}>
            <div>
              <Link
                to={`/incidents/${item.id}`}
                style={{ display: 'inline-block', minHeight: 44, paddingTop: 10 }}
              >
                #{item.code} · {item.category}
                {item.locationText ? ` · ${item.locationText}` : ''}
                {item.messName ? ` · ${item.messName}` : ''}
                {item.meal ? ` · ${item.meal}` : ''}
              </Link>
              <span className="muted">
                {' '}
                · {statusText(item.status)} · {item.supporterCount}{' '}
                {item.supporterCount === 1 ? 'supporter' : 'supporters'}
              </span>
            </div>
            <button
              type="button"
              className="btn"
              style={{ width: '100%', minHeight: 44, marginTop: 4 }}
              onClick={() => void support(item)}
              disabled={busyId !== null || item.isSupporter || item.isReporter}
            >
              {busyId === item.id
                ? 'Adding…'
                : item.isReporter
                  ? 'You reported this'
                  : item.isSupporter
                  ? 'You are affected too'
                  : "I'm affected too"}
            </button>
            {errors[item.id] ? (
              <p className="error" role="alert" style={{ margin: '4px 0 0' }}>
                {errors[item.id]}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default SimilarIssues;
