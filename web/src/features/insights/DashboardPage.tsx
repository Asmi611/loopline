import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../../lib/api';

interface DashboardData {
  medianAckHours: number | null;
  medianAssignHours: number | null;
  verifiedResolutionRate: number | null;
  verifiedCount: number;
  unverifiedCount: number;
  awaitingCount: number;
  reopenRate: number | null;
  repeatRate: number | null;
  alertReviewLatencyHours: number | null;
  openByCategory: Array<{ category: string; count: number }>;
  openByBlock: Array<{ block: string; count: number }>;
}

function MetricCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <div className="muted" style={{ fontSize: '0.85rem' }}>
        {label}
      </div>
      <div style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: 4 }}>{value}</div>
      {sub ? (
        <div className="muted" style={{ fontSize: '0.82rem', marginTop: 4 }}>
          {sub}
        </div>
      ) : null}
    </div>
  );
}

function CssBarList({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; count: number }>;
}) {
  const max = items.reduce((m, x) => Math.max(m, x.count), 0);
  return (
    <section className="card">
      <h2 style={{ marginTop: 0, fontSize: '1.05rem' }}>{title}</h2>
      {items.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          no data yet
        </p>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          {items.map((item) => {
            const pct = max > 0 ? Math.round((item.count / max) * 100) : 0;
            return (
              <div key={item.label}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem' }}>
                  <span>{item.label}</span>
                  <strong>{item.count}</strong>
                </div>
                <div
                  style={{
                    height: 10,
                    background: '#eef1f5',
                    borderRadius: 999,
                    overflow: 'hidden',
                    marginTop: 4,
                  }}
                >
                  <div
                    style={{
                      width: `${pct}%`,
                      height: '100%',
                      background: 'var(--primary)',
                      borderRadius: 999,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function DashboardPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<DashboardData>('/insights/dashboard')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError) {
          if (err.status === 401) {
            navigate('/login');
            return;
          }
          setError(err.message);
        } else {
          setError('Could not load dashboard.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  return (
    <main className="page">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <h1 style={{ marginBottom: 4 }}>Operations Dashboard</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/staff" className="btn">
            Staff queue
          </Link>
          <Link to="/alerts" className="btn">
            Alerts
          </Link>
        </div>
      </div>

      <div className="card" role="note" style={{ background: '#eef4ff', borderColor: '#bfd4ff' }}>
        <strong>Synthetic demo data</strong> — numbers below reflect seeded/test incidents only, not live campus performance.
      </div>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p className="muted">Loading metrics...</p>
      ) : !data ? null : (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: 12,
              marginBottom: 12,
            }}
          >
            <MetricCard
              label="Median acknowledgement time"
              value={data.medianAckHours !== null ? `${data.medianAckHours} h` : 'no data yet'}
            />
            <MetricCard
              label="Median time to assignment"
              value={data.medianAssignHours !== null ? `${data.medianAssignHours} h` : 'no data yet'}
            />
            <MetricCard
              label="Verified resolution rate"
              value={data.verifiedResolutionRate !== null ? `${data.verifiedResolutionRate}%` : 'no data yet'}
              sub={`Verified: ${data.verifiedCount} · Unverified: ${data.unverifiedCount} · Awaiting: ${data.awaitingCount}`}
            />
            <MetricCard
              label="Reopen rate"
              value={data.reopenRate !== null ? `${data.reopenRate}%` : 'no data yet'}
            />
            <MetricCard
              label="Repeat rate (90d)"
              value={data.repeatRate !== null ? `${data.repeatRate}%` : 'no data yet'}
            />
            <MetricCard
              label="Alert review latency"
              value={
                data.alertReviewLatencyHours !== null
                  ? `${data.alertReviewLatencyHours} h`
                  : 'no data yet'
              }
            />
          </div>

          <CssBarList
            title="Open incidents by category"
            items={data.openByCategory.map((c) => ({ label: c.category, count: c.count }))}
          />
          <CssBarList
            title="Open incidents by block"
            items={data.openByBlock.map((b) => ({ label: b.block, count: b.count }))}
          />
        </>
      )}
    </main>
  );
}

export default DashboardPage;
