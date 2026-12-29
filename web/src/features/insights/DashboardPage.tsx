import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../../lib/api';
import { ProofWall } from './ProofWall';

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

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi-card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub ? (
        <div className="muted" style={{ marginTop: 6 }}>
          {sub}
        </div>
      ) : null}
    </div>
  );
}

function BarList({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; count: number }>;
}) {
  const max = items.reduce((m, x) => Math.max(m, x.count), 0);
  return (
    <section className="card">
      <h2>{title}</h2>
      {items.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          No open incidents right now.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {items.map((item) => {
            const pct = max > 0 ? Math.round((item.count / max) * 100) : 0;
            return (
              <div key={item.label}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15 }}>
                  <span>{item.label}</span>
                  <strong className="tabular">{item.count}</strong>
                </div>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading dashboard">
      <div className="proof-wall">
        <div className="skeleton" style={{ height: 18, width: 160, marginBottom: 12 }} />
        <div className="skeleton" style={{ height: 40, width: 120, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 12, width: '100%' }} />
      </div>
      <div className="kpi-grid">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="kpi-card">
            <div className="skeleton" style={{ height: 14, width: 120, marginBottom: 10 }} />
            <div className="skeleton" style={{ height: 28, width: 80 }} />
          </div>
        ))}
      </div>
    </div>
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
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 12,
        }}
      >
        <div>
          <h1>Operations Dashboard</h1>
          <p className="muted" style={{ margin: 0 }}>
            Resolution proof, response latency, and open workload.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/staff" className="btn">
            Staff queue
          </Link>
          <Link to="/alerts" className="btn">
            Alerts
          </Link>
        </div>
      </div>

      <div className="notice-soft" role="note">
        <strong>Synthetic demo data</strong> — metrics reflect seeded and test incidents only, not live campus performance.
      </div>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <DashboardSkeleton />
      ) : !data ? null : (
        <>
          <ProofWall
            verifiedCount={data.verifiedCount}
            awaitingCount={data.awaitingCount}
            unverifiedCount={data.unverifiedCount}
            verifiedResolutionRate={data.verifiedResolutionRate}
          />

          <div className="kpi-grid">
            <KpiCard
              label="Median acknowledgement time"
              value={data.medianAckHours !== null ? `${data.medianAckHours} h` : 'no data yet'}
            />
            <KpiCard
              label="Median time to assignment"
              value={data.medianAssignHours !== null ? `${data.medianAssignHours} h` : 'no data yet'}
            />
            <KpiCard
              label="Reopen rate"
              value={data.reopenRate !== null ? `${data.reopenRate}%` : 'no data yet'}
            />
            <KpiCard
              label="Repeat rate (90d)"
              value={data.repeatRate !== null ? `${data.repeatRate}%` : 'no data yet'}
            />
            <KpiCard
              label="Alert review latency"
              value={
                data.alertReviewLatencyHours !== null
                  ? `${data.alertReviewLatencyHours} h`
                  : 'no data yet'
              }
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
            <BarList
              title="Open incidents by category"
              items={data.openByCategory.map((c) => ({ label: c.category, count: c.count }))}
            />
            <BarList
              title="Open incidents by block"
              items={data.openByBlock.map((b) => ({ label: b.block, count: b.count }))}
            />
          </div>
        </>
      )}
    </main>
  );
}

export default DashboardPage;
