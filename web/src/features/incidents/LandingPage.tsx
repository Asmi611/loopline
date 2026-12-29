import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

const LOOP_PATH =
  'M54 40C47 48 41 52 32 52C20 52 12 43 12 32S20 12 32 12C45 12 52 25 62 38C68 46 72 52 79 52C83 52 85 49 88 45L108 15';

type Outcome = 'none' | 'verified' | 'reopened';

interface StepInfo {
  title: string;
  body: string;
  status: string;
  ticket: string;
}

const STEPS: StepInfo[] = [
  {
    title: 'Report or join',
    body: 'A resident reports a broken tap in Block B. Another resident with the same problem can join the ticket instead of filing a new one.',
    status: 'Open',
    ticket: 'A resident reports a broken tap in Block B. Neighbours can join the same ticket.',
  },
  {
    title: 'Warden assigns a due time',
    body: 'A warden takes ownership, names a worker and sets a due time. The ticket now has one accountable owner and a visible next step.',
    status: 'Assigned',
    ticket: 'The warden assigned a worker and set a due time.',
  },
  {
    title: 'Worker updates by link with no app',
    body: 'The worker opens an expiring link for this one ticket, with no app and no account. Marking it Done sends it back to the resident, not to Verified.',
    status: 'Awaiting confirmation',
    ticket: 'The worker opened the link and marked the work done. The resident must still check it.',
  },
  {
    title: 'Resident confirms or reopens',
    body: 'The resident checks the fix. Confirm closes the ticket as Verified. Reopen sends it back to the warden with a reason. If nobody answers, it closes as unverified.',
    status: 'Awaiting confirmation',
    ticket: 'The resident checks the fix. Confirm closes it as Verified. Reopen sends it back.',
  },
];

// Accents in step order: amber, blue, violet, green.
const STEP_ICONS = [
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v8M8 12h8" />
  </>,
  <>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 20c0-4 4-6 8-6s8 2 8 6" />
  </>,
  <>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5" />
  </>,
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12l3 3 5-6" />
  </>,
];

const FEATURE_ICONS = [
  <>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3.5" />
  </>,
  <>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </>,
  <>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </>,
];

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={24}
      height={24}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function LandingPage() {
  const [active, setActive] = useState(0);
  const [outcome, setOutcome] = useState<Outcome>('none');
  const stepRefs = useRef<Array<HTMLDivElement | null>>([]);

  useEffect(() => {
    const nodes = stepRefs.current.filter((node): node is HTMLDivElement => node !== null);
    if (nodes.length === 0 || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = Number((entry.target as HTMLElement).dataset.step);
          if (!Number.isNaN(index)) setActive(index);
        }
      },
      { rootMargin: '-45% 0px -45% 0px', threshold: 0 },
    );

    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Moving to a new step shows that step's ticket again.
  useEffect(() => {
    setOutcome('none');
  }, [active]);

  const lastStep = STEPS.length - 1;
  const onLastStep = active === lastStep;
  const step = STEPS[active] ?? STEPS[0]!;
  // Verified and Reopened show only while step 4 is active.
  const verified = onLastStep && outcome === 'verified';
  const reopened = onLastStep && outcome === 'reopened';

  const ticketStatus = verified
    ? 'Verified closed'
    : reopened
      ? 'Reopened'
      : step.status;
  const ticketDetail = verified
    ? 'The resident confirmed the fix.'
    : reopened
      ? 'The resident reopened the ticket. It goes back to the warden. More reopens show as Escalated.'
      : step.ticket;

  const fillPercent = Math.round(((active + 1) / STEPS.length) * 100);

  return (
    <main className="landing-page">
      <section className="landing-hero" aria-labelledby="landing-title">
        <div className="landing-hero-inner">
          <svg
            className="landing-hero-loop"
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 120 64"
            fill="none"
          >
            <path pathLength={1} d={LOOP_PATH} />
            <path
              className="landing-hero-loop-echo"
              pathLength={1}
              d={LOOP_PATH}
              transform="translate(8 -7) scale(0.92)"
            />
          </svg>
          <h1 className="landing-title" id="landing-title">
            From scattered reports to verified resolution.
          </h1>
          <p className="landing-hero-line">
            A hostel or mess issue gets buried in the group chat, with no owner, no next step and no
            proof that it was fixed.
          </p>
          <Link className="btn btn-primary landing-hero-cta" to="/login">
            Try the demo
          </Link>
        </div>
      </section>

      <section className="landing-demo" aria-labelledby="landing-demo-title">
        <h2 className="landing-section-title" id="landing-demo-title">
          One sample ticket, four steps
        </h2>
        <div className="landing-demo-grid">
          <div className="landing-ticket-sticky">
            <article
              className={`landing-ticket landing-accent-${active}`}
              aria-label="Sample ticket"
            >
              <div className="landing-ticket-top">
                <span className="landing-sample">Sample</span>
                <h3 className="landing-ticket-title">Broken tap, Block B</h3>
              </div>
              <div className="landing-ticket-inner">
                <div className="landing-ticket-progress" aria-hidden="true">
                  {STEPS.map((item, index) => (
                    <span
                      key={item.title}
                      className={`landing-seg landing-seg-${index}${
                        index <= active ? ' is-on' : ''
                      }`}
                    />
                  ))}
                </div>
                <div className="landing-ticket-body" key={`${active}-${outcome}`} aria-live="polite">
                  <p className="landing-ticket-status">{ticketStatus}</p>
                  <p className="landing-ticket-detail">{ticketDetail}</p>
                  {verified ? (
                    <span className="verified-stamp landing-stamp">Verified</span>
                  ) : null}
                </div>
                <div className="landing-ticket-actions">
                  <button
                    type="button"
                    className="btn btn-primary landing-action landing-action-primary"
                    disabled={!onLastStep}
                    onClick={() => setOutcome('verified')}
                  >
                    Press to verify
                  </button>
                  <button
                    type="button"
                    className="btn landing-action"
                    disabled={!onLastStep}
                    onClick={() => setOutcome('reopened')}
                  >
                    Reopen
                  </button>
                </div>
                {!onLastStep ? (
                  <p className="landing-ticket-hint">Buttons work at step 4.</p>
                ) : null}
              </div>
            </article>
          </div>

          <div className="landing-steps">
            <div className="landing-steps-rail" aria-hidden="true">
              <span className="landing-steps-fill" style={{ height: `${fillPercent}%` }} />
            </div>
            {STEPS.map((item, index) => (
              <div
                key={item.title}
                ref={(node) => {
                  stepRefs.current[index] = node;
                }}
                data-step={index}
                className={`landing-step landing-accent-${index}${
                  index === active ? ' landing-step-active' : ''
                }`}
              >
                <span className="landing-step-icon">
                  <Icon>{STEP_ICONS[index]}</Icon>
                </span>
                <span className="landing-step-num">Step {index + 1}</span>
                <h3 className="landing-step-title">{item.title}</h3>
                <p className="landing-step-body">{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="landing-features" aria-labelledby="landing-features-title">
        <h2 className="landing-section-title" id="landing-features-title">
          What else the ticket keeps
        </h2>
        <div className="landing-features-grid">
          <article className="landing-feature">
            <span className="landing-feature-icon">
              <Icon>{FEATURE_ICONS[0]}</Icon>
            </span>
            <h3>Same-meal review requested</h3>
            <p>
              When three different residents report the same mess and meal within 3 hours, staff
              get one alert: “Multiple reports associated with this meal — review requested.” Never
              a food-safety verdict.
            </p>
          </article>
          <article className="landing-feature">
            <span className="landing-feature-icon">
              <Icon>{FEATURE_ICONS[1]}</Icon>
            </span>
            <h3>Repeat history</h3>
            <p>
              Each location and category keeps its past reports, how often it returns, response
              time and outcome. No vendor ranking.
            </p>
          </article>
          <article className="landing-feature">
            <span className="landing-feature-icon">
              <Icon>{FEATURE_ICONS[2]}</Icon>
            </span>
            <h3>Private photos</h3>
            <p>
              Photos are visible only to the people allowed to see that ticket. Location data is
              stripped in the browser before upload.
            </p>
          </article>
        </div>
      </section>

      <section className="landing-closing" aria-labelledby="landing-closing-title">
        <h2 className="landing-closing-title" id="landing-closing-title">
          Every issue gets an owner, a next step and an outcome.
        </h2>
        <Link className="btn landing-closing-cta" to="/login">
          Try the demo
        </Link>
      </section>

      <footer className="landing-footer">
        Prototype with synthetic data. Not an emergency service.
      </footer>
    </main>
  );
}
