import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Status } from '../../../../shared/contract';
import { ApiError, STUB_MODE } from '../../lib/api';
import { fetchStaffQueue } from './api';
import type { StaffQueueItemDTO } from './api';
import {
  CATEGORY_OPTIONS,
  STATUS_OPTIONS,
  categoryLabel,
  formatAgeHours,
  formatKolkata,
  locationLabel,
  staffErrorMessage,
  statusLabel,
} from './logic';
import './staff.css';

type PageState = 'loading' | 'ready' | 'error' | 'unauthorized' | 'forbidden';

function severityBadgeClass(severity: string): string {
  if (severity === 'severe') return 'badge staff-badge-danger';
  if (severity === 'high') return 'badge staff-badge-warn';
  return 'badge';
}

export function StaffPage() {
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState<Status | ''>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [state, setState] = useState<PageState>('loading');
  const [items, setItems] = useState<StaffQueueItemDTO[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setState('loading');
    setErrorText(null);
    try {
      const data = await fetchStaffQueue({
        status: statusFilter || undefined,
        category: categoryFilter || undefined,
      });
      if (seq !== reqSeqRef.current) return;
      setItems(data);
      setState('ready');
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        if (!STUB_MODE) {
          navigate('/login', { replace: true });
          return;
        }
        setState('unauthorized');
        return;
      }
      if (err instanceof ApiError && err.status === 403) {
        setState('forbidden');
        return;
      }
      setErrorText(staffErrorMessage(err, 'Could not load the staff queue.'));
      setState('error');
    }
  }, [categoryFilter, navigate, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasFilters = statusFilter !== '' || categoryFilter !== '';

  function clearFilters() {
    setStatusFilter('');
    setCategoryFilter('');
  }

  return (
    <main className="page staff-page">
      <div className="staff-header">
        <h1>Staff queue</h1>
        <button
          type="button"
          className="btn"
          onClick={() => void load()}
          disabled={state === 'loading'}
        >
          Refresh
        </button>
      </div>

      <div className="card staff-filters">
        <label className="staff-filter-field">
          <span className="muted">Status</span>
          <select
            className="field"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as Status | '')}
          >
            <option value="">Active (not closed)</option>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="staff-filter-field">
          <span className="muted">Category</span>
          <select
            className="field"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="">All categories</option>
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          className="btn"
          onClick={clearFilters}
          disabled={!hasFilters}
        >
          Clear filters
        </button>
      </div>

      {state === 'loading' ? <p className="muted">Loading queue…</p> : null}

      {state === 'unauthorized' ? (
        <div className="card">
          <p className="error" role="alert">
            Choose a staff user or log in, then tap Retry.
          </p>
          <button type="button" className="btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}

      {state === 'forbidden' ? (
        <div className="card">
          <p className="error" role="alert">
            This queue is only for wardens and admins.
          </p>
          <Link className="btn" to="/">
            My incidents
          </Link>
        </div>
      ) : null}

      {state === 'error' ? (
        <div className="card">
          <p className="error" role="alert">
            {errorText ?? 'Could not load the staff queue.'}
          </p>
          <button type="button" className="btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}

      {state === 'ready' && items.length === 0 ? (
        <div className="card">
          <p style={{ margin: '0 0 8px' }}>
            <strong>{hasFilters ? 'No incidents match these filters.' : 'No active incidents.'}</strong>
          </p>
          {hasFilters ? (
            <button type="button" className="btn" onClick={clearFilters}>
              Clear filters
            </button>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              New resident reports will show up here automatically.
            </p>
          )}
        </div>
      ) : null}

      {state === 'ready' && items.length > 0 ? (
        <>
          <ul className="staff-card-list">
            {items.map((item) => (
              <li key={item.id}>
                <Link className="card staff-card-link" to={`/incidents/${item.id}`}>
                  <div className="staff-card-top">
                    <strong>
                      #{item.code} · {categoryLabel(item.category)}
                    </strong>
                    <span className="badge">{statusLabel(item.status)}</span>
                  </div>
                  <div className="staff-badges">
                    <span className={severityBadgeClass(item.severity)}>{item.severity}</span>
                    {item.overdue ? (
                      <span className="badge staff-badge-danger">Overdue</span>
                    ) : null}
                    {item.reopenCount >= 2 ? (
                      <span className="badge staff-badge-danger">Escalated</span>
                    ) : null}
                  </div>
                  <dl className="staff-meta">
                    <div className="staff-meta-item">
                      <dt className="muted">Location</dt>
                      <dd style={{ margin: 0 }}>{locationLabel(item)}</dd>
                    </div>
                    <div className="staff-meta-item">
                      <dt className="muted">Age</dt>
                      <dd style={{ margin: 0 }}>{formatAgeHours(item.ageHours)}</dd>
                    </div>
                    <div className="staff-meta-item">
                      <dt className="muted">Due</dt>
                      <dd style={{ margin: 0 }}>{formatKolkata(item.dueAt)}</dd>
                    </div>
                    <div className="staff-meta-item">
                      <dt className="muted">Supporters / Related</dt>
                      <dd style={{ margin: 0 }}>
                        {item.supporterCount} / {item.relatedCount}
                      </dd>
                    </div>
                  </dl>
                </Link>
              </li>
            ))}
          </ul>

          <div className="card staff-table-wrap">
            <table className="staff-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Category</th>
                  <th>Severity</th>
                  <th>Status</th>
                  <th>Location</th>
                  <th>Age</th>
                  <th>Due</th>
                  <th>Supporters</th>
                  <th>Related</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.id}
                    className="staff-row-link"
                    onClick={() => navigate(`/incidents/${item.id}`)}
                  >
                    <td>
                      <Link
                        className="staff-table-link"
                        to={`/incidents/${item.id}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        #{item.code}
                      </Link>
                    </td>
                    <td>{categoryLabel(item.category)}</td>
                    <td>
                      <span className={severityBadgeClass(item.severity)}>{item.severity}</span>
                    </td>
                    <td>
                      <span className="badge">{statusLabel(item.status)}</span>
                      {item.reopenCount >= 2 ? (
                        <>
                          {' '}
                          <span className="badge staff-badge-danger">Escalated</span>
                        </>
                      ) : null}
                    </td>
                    <td>{locationLabel(item)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{formatAgeHours(item.ageHours)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {formatKolkata(item.dueAt)}
                      {item.overdue ? (
                        <>
                          {' '}
                          <span className="badge staff-badge-danger">Overdue</span>
                        </>
                      ) : null}
                    </td>
                    <td>{item.supporterCount}</td>
                    <td>{item.relatedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </main>
  );
}

export default StaffPage;
