# Dev 4 decision log — Insight & Delivery

Decisions taken from the Blueprint defaults. Update this file when a team decision changes.

Built = in the code now. Planned = agreed for a later card, not built yet.

| # | Status | Decision | Why | Alternative rejected |
|---|---|---|---|---|
| 1 | Planned | Cluster threshold is `CLUSTER_MIN=3` distinct residents (reporters + supporters) for `category='food'`, same `mess_id` and `meal`. | Avoids single-person noise while catching a shared meal issue early enough for staff review. | Threshold of 1 (too noisy for a cluster alert) or 10 (too slow for a single meal service). |
| 2 | Planned | Cluster window is `CLUSTER_WINDOW_HOURS=3` hours of `occurred_at`, locked per `(mess_id, meal, IST date)` via `pg_advisory_xact_lock`. | Matches a single meal service window and prevents duplicate live cluster alerts under concurrent reports. | Calendar day without a 3-hour window (mixes unrelated times) or no advisory lock (race condition creates two alerts). |
| 3 | Planned | Severe rule: `severity='severe'` on `food` or `safety` creates an immediate `severe` alert and notifies wardens once per incident. | Urgent safety or severe food issues cannot wait for 3 distinct reporters. | Waiting for a cluster of 3 on severe incidents. |
| 4 | Planned | Language: alerts say "Multiple reports associated with this meal — review requested." Never label food "unsafe" or "contaminated", and never rank vendors. | Loopline surfaces operational patterns for human review; it does not make food-safety verdicts. | Automated safety verdicts or public vendor scores (unvalidated and legally/factually risky). |
| 5 | Planned | Data retention: prototype-only retention (90-day window for repeat history; synthetic demo data only in public deployments). | Keeps queries bounded and avoids storing real personal data in a hackathon prototype. | Indefinite retention of real student data without a campus privacy policy. |
