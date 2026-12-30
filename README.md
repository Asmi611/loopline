# Loopline — Campus Incident & Resolution Intelligence

**"From scattered reports to verified resolution."**
Built for the Lambda Hackathon (Dev Duel, IIT Hyderabad) · Theme: *Beyond the Group Chat* · Focus area: *Hostel and mess issues*.

> **Not an emergency service:** Loopline is for routine hostel and mess issue tracking. For medical, fire, or urgent safety emergencies, contact campus emergency services directly.

- **Live link:** https://loopline-48fn.onrender.com
- **Demo video:** [Watch on Google Drive](https://drive.google.com/file/d/1RIMMp-Ipf7Hxf9kIhRCxapL1w92X3sg2/view?usp=sharing)
- **Repository:** https://github.com/Asmi611/loopline

---

## 1. Problem & Users

Our starting assumption, not confirmed by our interviews, was that hostel and mess issues often get lost in WhatsApp groups or Google Forms:
- **Buried context:** Messages scroll away; no one knows if an issue is already reported or repeating every month.
- **No clear owner:** Residents cannot see who acknowledged the issue, who is assigned, or when it is due.
- **Unverified closure:** Maintenance marks work "done", but residents have no structured way to confirm or reopen it.

**Users:**
- **Residents:** Report issues, join existing reports ("I'm affected too"), upload photos, track timeline, and confirm or reopen fixes.
- **Wardens & Admins:** Triage the staff queue, assign workers with due times, review same-meal food alerts, and inspect repeat history and operations metrics.
- **Maintenance Workers:** Update ticket status (`Start`, `Need part`, `Done`) from an expiring one-ticket phone link with no app or login.

**User research (small sample):** We interviewed 3 residents. 2 of 3 described a slow or unresolved problem (food in both cases). None of the 3 mentioned using WhatsApp or a form; they raised issues in person or at committee meetings. All 3 knew who was responsible. We did not interview staff or run the worker usability test, so staff adoption and worker update time are untested. Details: [research summary](docs/research/summary.md).

---

## 2. Solution & Golden Workflow

1. **Report:** Resident submits an incident (with an `Idempotency-Key` to prevent double-submit duplicates) and sees similar open issues before creating a duplicate.
2. **Join ("I'm affected too"):** Other residents add their support once per account instead of creating duplicate tickets.
3. **Assign + Due time:** Warden acknowledges and assigns a worker with a due date, generating an expiring one-ticket link (`APP_URL/w#<token>`).
4. **Worker update by link:** Worker opens the link on their phone and taps `Start` → `Need part` / `Done` in under 20 seconds.
5. **Resident confirms or reopens:** Only the original reporter can `Confirm` (`verified_closed`) or `Reopen` with a reason (`2+` reopens mark the ticket Escalated). Silence after `CONFIRM_TIMEOUT_HOURS` (48 h) moves it to `closed_unverified`.
6. **Same-meal signal & Repeat history:**
   - **Same-meal signal:** `CLUSTER_MIN` (3) distinct residents (reporters + supporters) reporting `food` issues for the same mess + meal within `CLUSTER_WINDOW_HOURS` (3 h) trigger one `"Multiple reports associated with this meal — review requested"` alert. Severe food/safety reports trigger an immediate `severe` alert.
   - **Repeat history:** Surfaces 90-day count, outcomes, and median acknowledgement time per location/mess and category (no vendor ranking or scores).

---

## 3. Architecture

One Node 22 + Express + TypeScript process serves the REST API (`/api/*`) and, in production, the built React + Vite frontend, backed by a single PostgreSQL database (Neon).

```mermaid
flowchart LR
  B["Browser (React + Vite)"] -- "JSON over /api, cookie sid" --> E["Express App"]
  E -- "requireAuth / requireRole" --> MOD["Modules: auth, incidents, community, attachments, resolution, staff, worker, insights, notifications"]
  MOD -- "zod + applyTransition + withTx" --> DB[(PostgreSQL)]
  E -- "events (post-commit)" --> INS["insights.evaluate()"]
  INS -- "pg_advisory_xact_lock + notify()" --> DB
  CRON["External Cron / 5m timer"] -- "POST /api/jobs/tick (X-Job-Secret)" --> E
```

---

## 4. Data Model (`db/migrations/000_core.sql`)

- `users`: `id, name, email, password_hash, role (resident|warden|admin), block`
- `locations`, `messes`: campus blocks/floors and dining halls
- `incidents`: `code, category, severity, description, location_id, mess_id, meal, occurred_at, status, owner_id, due_at, review_at, created_by, version, reopen_count, flagged, idempotency_key`
- `incident_supporters`: `(incident_id, user_id)` primary key — one support per resident
- `incident_events`: append-only audit log enforced by PostgreSQL `events_append_only` trigger (blocks `UPDATE` and `DELETE`)
- `assignments`: expiring worker links (`token_hash` = SHA-256 only, `expires_at`, `revoked_at`)
- `attachments`: JPEG/PNG/WebP bytes (`<= 2 MB`, max 3 per incident)
- `safety_alerts` & `alert_incidents`: `cluster` (unique live index per `(mess_id, meal, service_date)`) and `severe` alerts
- `notifications`: per-recipient in-app notifications with unique `idempotency_key`

---

## 5. Tech Stack

- **Backend:** Node 22, TypeScript (strict), Express 5, `pg` (parameterised SQL), `zod`, `jsonwebtoken`, `bcryptjs`, `cookie-parser`, `express-rate-limit`, `multer`
- **Frontend:** React 19, Vite, `react-router-dom`
- **Testing:** Vitest, Supertest
- **Database & Hosting:** PostgreSQL (Neon), Render Web Service

---

## 6. Local Setup (from a clean clone)

```bash
git clone https://github.com/Asmi611/loopline.git
cd loopline
npm ci
cp .env.example .env
```

Fill `DATABASE_URL` and `TEST_DATABASE_URL` (use **two separate** PostgreSQL databases — tests wipe `TEST_DATABASE_URL`), then run:

```bash
npm run db:migrate
npm run db:seed
npm run check
npm run dev
```

Open `http://localhost:5173`.

### Environment Variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Primary PostgreSQL connection string |
| `TEST_DATABASE_URL` | Separate PostgreSQL connection string for Vitest |
| `SESSION_SECRET` | Secret for signing `sid` JWT cookies |
| `JOB_SECRET` | Secret header (`X-Job-Secret`) for `POST /api/jobs/tick` |
| `AUTH_STUB` | Set `1` locally for `X-Demo-User` header; **never set in production** |
| `VITE_AUTH_STUB` | Set `1` locally for header user switcher; **never set in production** |
| `APP_URL` | Public base URL (used for worker links & CORS/Origin checks) |
| `CLUSTER_MIN` | Distinct residents needed for meal cluster alert (default `3`) |
| `CLUSTER_WINDOW_HOURS` | Time window in hours for meal cluster (default `3`) |
| `CONFIRM_TIMEOUT_HOURS` | Hours before `awaiting_confirmation` becomes `closed_unverified` (default `48`) |
| `WORKER_LINK_HOURS` | Worker token expiry in hours (default `24`) |

### Production Deployment Settings (Render Free)

- **Hosting & proxy:** Render Free Web Service (`1` instance behind Render's reverse proxy; `trust proxy` is set to 1`).
- **Environment on Render:** `APP_URL=https://loopline-48fn.onrender.com`, `NODE_ENV=production`, `SESSION_SECRET` & `JOB_SECRET` set to 64-char random values, `WORKER_LINK_HOURS` unset (defaults to `24` hours).
- **Stub auth:** `AUTH_STUB` and `VITE_AUTH_STUB` are **not set** in production (`X-Demo-User` returns `401`).
- **Customisation & deployment:** `WORKER_LINK_HOURS` (24h default), `APP_URL`, `JOB_SECRET`, and `AUTH_STUB` / `VITE_AUTH_STUB` off are verified on Render; `cron-job.org` ticks `/api/jobs/tick` every 10 minutes.

### Synthetic Demo Accounts (`npm run db:seed`)

Password for all demo accounts: `demo1234`

- Residents: `resident1@demo.test`, `resident2@demo.test`, `resident3@demo.test`, `resident4@demo.test`
- Warden: `warden@demo.test`
- Admin: `admin@demo.test`

---

## 7. Tests

```bash
npm run check    # runs TypeScript typecheck (server + web) and Vitest integration suite
```

All tests use `server/test/factories.ts` against `TEST_DATABASE_URL`, covering state machine transitions, concurrency/version locking, role/visibility enforcement, duplicate support, photo magic bytes, auth cookie/rate-limit/production stub rules, same-meal clustering, notifications, repeat history, and dashboard formulas.

---

## 8. Messy Cases & Edge-Case Handling

| Case | Behaviour |
|---|---|
| Double-tap / retry on submit | `Idempotency-Key` returns the existing incident instead of duplicating |
| Two staff edit at once | Optimistic `version` check returns `409 VERSION_CONFLICT` |
| Tampering with history | No delete route; DB trigger `events_append_only` blocks `UPDATE`/`DELETE` on `incident_events` |
| Duplicate fault reports | Similar issues shown before submit; "I'm affected too" counted once per resident |
| "Done" but not fixed | Only reporter can `confirm` or `reopen` with reason (`2+` reopens = Escalated) |
| Resident never answers | Reminder + timeout job transitions to `closed_unverified` |
| Worker link forwarded/old | Single-ticket, 24 h expiry, SHA-256 hashed, revocable, no reporter identity |
| Food cluster / severe report | Advisory lock per `(mess_id, meal, IST date)`; 3 distinct residents in 3 h → 1 review alert |
| Retaliation fear | Reporter identity hidden from other residents and workers (visible to wardens/admins) |

---

## 9. Honest Limitations

- **Photos in Postgres:** Prototype-only; at 10× scale, attachments should move to object storage.
- **In-process rate limits & timers:** Memory-backed `express-rate-limit` resets on restart; free-tier hosting sleeps when idle, requiring an external scheduler (`POST /api/jobs/tick`).
- **No email/SMS/WhatsApp delivery:** Notifications are in-app only; wardens share worker links manually.
- **No pagination or automated browser UI tests:** Lists are bounded; automated tests cover the API and database via Supertest/Vitest.
- **Synthetic metrics:** Dashboard numbers reflect seeded/test data only and are labelled accordingly.

---

## 10. Open-Source Credits (`package.json`)

- **Express** (MIT), **pg** (MIT), **zod** (MIT), **jsonwebtoken** (MIT), **bcryptjs** (MIT), **cookie-parser** (MIT), **express-rate-limit** (MIT), **multer** (MIT), **dotenv** (BSD-2-Clause)
- **React** & **React DOM** (MIT), **react-router-dom** (MIT), **Vite** (MIT), **TypeScript** (Apache-2.0), **Vitest** (MIT), **Supertest** (MIT), **tsx** (MIT), **concurrently** (MIT)

## 11. AI Tools Disclosure

- **AI tools:** Google Antigravity (Gemini models), Freebuff, Claude, Gemini (logo ideas), InShot (AI voice-over in the demo video).
- **Video editing:** VEED, Clideo and InShot (minor edits).
