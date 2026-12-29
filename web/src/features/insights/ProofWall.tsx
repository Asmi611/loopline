export interface ProofWallProps {
  verifiedCount: number;
  awaitingCount: number;
  unverifiedCount: number;
  verifiedResolutionRate: number | null;
}

export function ProofWall({
  verifiedCount,
  awaitingCount,
  unverifiedCount,
  verifiedResolutionRate,
}: ProofWallProps) {
  const total = verifiedCount + awaitingCount + unverifiedCount;
  const vPct = total > 0 ? Math.round((verifiedCount / total) * 100) : 0;
  const aPct = total > 0 ? Math.round((awaitingCount / total) * 100) : 0;
  const uPct = total > 0 ? Math.max(0, 100 - vPct - aPct) : 0;

  return (
    <section className="proof-wall" aria-label="Proof of resolution summary">
      <div className="proof-wall-hero">
        <div>
          <div className="kpi-label" style={{ marginBottom: 4 }}>
            Verified resolution rate
          </div>
          <div className="proof-wall-rate">
            {verifiedResolutionRate !== null ? `${verifiedResolutionRate}%` : 'No data yet'}
          </div>
        </div>
        <div className="muted tabular" style={{ textAlign: 'right' }}>
          {total > 0
            ? `${verifiedCount} resident-verified out of ${total} closed or awaiting`
            : 'Waiting for first closed or awaiting incident'}
        </div>
      </div>

      <div className="proof-bar" role="img" aria-label="Resolution breakdown bar">
        {vPct > 0 && <div className="proof-seg-verified" style={{ width: `${vPct}%` }} />}
        {aPct > 0 && <div className="proof-seg-awaiting" style={{ width: `${aPct}%` }} />}
        {uPct > 0 && <div className="proof-seg-unverified" style={{ width: `${uPct}%` }} />}
      </div>

      <div className="proof-legend">
        <span>
          <span className="proof-dot" style={{ background: 'var(--primary)' }} />
          Verified closed: <strong>{verifiedCount}</strong>
        </span>
        <span>
          <span className="proof-dot" style={{ background: '#7aa7d9' }} />
          Awaiting confirmation: <strong>{awaitingCount}</strong>
        </span>
        <span>
          <span className="proof-dot" style={{ background: '#d98276' }} />
          Closed unverified: <strong>{unverifiedCount}</strong>
        </span>
      </div>
    </section>
  );
}

export default ProofWall;
