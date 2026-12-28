# LOOPLINE — Project Documentation

**Campus Incident & Resolution Intelligence** · *"From scattered reports to verified resolution."*

> Loopline is **not an emergency service**. For medical, fire, or urgent safety emergencies, contact campus emergency services directly.

---

## 1. Problem & Users

Hostel and mess complaints in campus residential life are typically posted in informal WhatsApp groups or static forms. That creates four recurring gaps:
1. **No single owner:** Messages scroll away without an assigned staff member or due time.
2. **Duplicate noise:** Multiple residents report the same broken tap or mess issue separately.
3. **Unverified fixes:** Staff mark an issue resolved without confirmation from the resident who reported it.
4. **Lost institutional memory:** Repeat faults in the same block or mess lack structured history.

### Target Users
- **Residents:** Report issues, support existing issues ("I'm affected too"), attach photos, follow timelines, and confirm or reopen resolutions.
- **Wardens & Admins:** Manage the staff queue, assign workers with due times, review meal/safety alerts, and track repeat history and operational metrics.
- **Maintenance Workers:** Update assigned tickets (`Start`, `Need part`, `Done`) via an expiring one-ticket web link without installing an app or creating an account.

---

## 2. Why Current Tools Fail

- **Group chats (WhatsApp):** Good for quick conversation, weak as a system of record for ownership, permissions, status transitions, and verified closure.
- **Static forms / spreadsheets:** Collect submissions but lack live timelines, idempotent duplicate joining, optimistic concurrency control, and resident-verified closure.

---

## 3. Golden Workflow

1. **Report** (`POST /api/incidents` with `Idempotency-Key`) → creates `open` incident + `incident_events` row.
2. **Join** (`POST /api/community/incidents/:id/support`) → idempotent per-resident support count.
3. **Assign** (`POST /api/staff/incidents/:id/assign`) → sets owner, due time, and generates a SHA-256-hashed one-ticket worker link (`APP_URL/w#<token>`).
4. **Worker Update** (`POST /api/worker/task/action`) → `start` → `need_part` / `done` (`awaiting_confirmation`).
5. **Verify or Reopen** (`POST /api/resolution/...` or `/confirm` / `/reopen`) → only the reporter can verify (`verified_closed`) or reopen with a reason (`reopened`).
6. **Same-Meal Signal & Repeat History** (`GET /api/insights/...`) → 3 distinct residents for the same mess + meal within 3 hours raise one human-review alert; 90-day repeat history gives context per location/category.

---

## 4. Architecture

- **Single service:** Node 22 + Express 5 + TypeScript serves `/api/*` and, in production, the static React + Vite bundle.
- **Single database:** PostgreSQL (`pg` with parameterised queries and `withTx` transactions).
- **Server-authoritative state machine:** `applyTransition()` in `server/src/core/stateMachine.ts` uses `SELECT ... FOR UPDATE`, optimistic `version` checks (`409 VERSION_CONFLICT`), role checks (`403`), and an append-only `incident_events` table protected by a PostgreSQL trigger.
- **Post-commit events & jobs:** `events.emit()` triggers `insights.evaluate()` after commit, using `pg_advisory_xact_lock` per `(mess_id, meal, IST date)` to prevent duplicate cluster alerts under concurrency. Scheduled sweeps run via `POST /api/jobs/tick` (protected by `X-Job-Secret`).
