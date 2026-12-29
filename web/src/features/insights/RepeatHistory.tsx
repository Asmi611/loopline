import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';

export interface RepeatHistoryProps {
  locationId?: string;
  messId?: string;
  category: string;
}

interface RepeatResponse {
  count: number;
  firstDate: string | null;
  lastDate: string | null;
  medianAckHours: number | null;
  counts: {
    verified: number;
    unverified: number;
    open: number;
    reopened: number;
  };
  recent?: Array<{
    id: string;
    code: number;
    createdAt: string;
    status: string;
  }>;
}

const STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  assigned: 'Assigned',
  in_progress: 'In progress',
  waiting: 'Waiting',
  awaiting_confirmation: 'Awaiting confirmation',
  verified_closed: 'Verified closed',
  closed_unverified: 'Closed unverified',
  reopened: 'Reopened',
};

function formatStatus(status: string): string {
  return STATUS_LABELS[status] ?? status.replace(/_/g, ' ');
}

function formatDateIST(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
  });
}

export function RepeatHistory({ locationId, messId, category }: RepeatHistoryProps) {
  const [data, setData] = useState<RepeatResponse | null>(null);

  useEffect(() => {
    if (!category || (!locationId && !messId)) {
      setData(null);
      return;
    }

    const params = new URLSearchParams({ category });
    if (locationId) params.set('locationId', locationId);
    if (messId) params.set('messId', messId);
    const query = `/insights/repeat?${params.toString()}`;

    let cancelled = false;
    const load = () => {
      api<RepeatResponse>(query)
        .then((res) => {
          if (!cancelled) setData(res);
        })
        .catch(() => {
          if (!cancelled) setData(null);
        });
    };

    load();
    const timer = window.setInterval(load, 15_000);
    window.addEventListener('focus', load);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [category, locationId, messId]);

  if (!data || data.count < 2) return null;

  return (
    <section className="card" aria-label="Repeat history">
      <h2 style={{ marginTop: 0, fontSize: '1.05rem' }}>Repeat history (last 90 days)</h2>
      <p style={{ marginTop: 0 }}>
        There have been <strong>{data.count}</strong> {category} reports at this location between{' '}
        {formatDateIST(data.firstDate)} and {formatDateIST(data.lastDate)}.
      </p>
      <p className="muted" style={{ marginBottom: 8 }}>
        Outcomes: {data.counts.verified} verified closed, {data.counts.unverified} closed unverified,{' '}
        {data.counts.open} open, {data.counts.reopened} reopened.
        {data.medianAckHours !== null
          ? ` Median time to first acknowledgement: ${data.medianAckHours} h.`
          : ' No acknowledgement timing data yet.'}
      </p>

      {data.recent && data.recent.length > 0 && (
        <div>
          <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Recent incidents</div>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {data.recent.map((item) => (
              <li key={item.id}>
                <Link to={`/incidents/${item.id}`}>#{item.code}</Link> · {formatDateIST(item.createdAt)} ·{' '}
                {formatStatus(item.status)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export default RepeatHistory;
