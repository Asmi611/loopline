# LOOPLINE — Blueprint and Shared Contract (v1, 27 Dec 2026)

**Campus Incident & Resolution Intelligence** · "From scattered reports to verified resolution."
Lambda Hackathon (Dev Duel), IIT Hyderabad · Theme "Beyond the Group Chat" · Focus area 3: **Hostel and mess issues**

> **Round 1 deadline: Tue 29 Dec 2026, 10:00 PM IST. Submit by 8:00 PM.**
> Everyone reads this file before their own guide. If a guide and this file disagree, **this file wins**.
> After the skeleton is merged, copy this file to `docs/contract/BLUEPRINT.md`.

---

## 0. What we are building

A hostel issue is posted in a WhatsApp group, gets buried, nobody owns it, it comes back next month and nobody can prove it was fixed. Loopline gives every issue **an accountable owner, a visible next step and a verified outcome**.

Ticketing, escalation and audit logs are **baseline** (FretBox and others have them). Never claim them as inventions. Our edge:

1. **Same-meal signal:** 3 distinct residents report the same mess + meal within 3 hours → "review requested". Never "unsafe". One severe report goes to a human at once.
2. **Repeat-incident context:** per location + category: how often, when, response time, outcome. No vendor score.
3. **Proof of resolution:** worker "Done" is not "Verified". The resident confirms or reopens. Silence → `closed_unverified`.
4. **No-app worker path:** an expiring one-ticket link. Opening it changes nothing.

**Golden workflow:** Report → "I'm affected too" → Assign + due time → Worker updates by link → Resident confirms/reopens → Repeat history.

### Marks (100)

| Criterion | Pts | How we earn it |
|---|---|---|
| Problem and workflow understanding | 20 | Interviews (§10), decision log, honest limits |
| Technical execution | 30 | Server state machine, version locking, idempotent jobs, tests, live link |
| Messy parts | 20 | §9: every row has an owner, a test and a demo answer |
| Usability | 15 | Phone-first, worker update under 20 s, no dead buttons |
| Presentation and Q&A (Round 2) | 15 | Each person explains their own code |

### Hard rules
- Synthetic data only. No real names, phones or photos.
- Public GitHub repo created after 17 Dec, with **regular commits from all 4**.
- **Live link + demo video are mandatory** (problem statement: otherwise disqualified).
- Video 2–5 minutes (ours: 4:30).
- README: setup, stack, architecture, credits, demo accounts, tests, limitations, **AI-tool disclosure**.
- Loopline is **not an emergency service** (show it on the report form and README).
- The name "Loopline" has not been checked for trademark or domain.

---

## 1. Scope lock

| Priority | Feature | Owner |
|---|---|---|
| P0 | Report, timeline, state machine, append-only events | Dev 1 |
| P0 | Resident confirm / reopen / closed-unverified | Dev 2 |
| P0 | Warden queue, assign + due time, worker link | Dev 3 |
| P0 | Demo login, same-meal alert, deployment | Dev 4 |
| P1 | "Me too" + similar suggestions, private photos, flag + rate limit | Dev 2 |
| P1 | Escalation reminders | Dev 3 |
| P1 | Repeat history, dashboard, in-app notifications, seed/reset | Dev 4 |
| Not building | ERP, gate pass, fees, AI chatbot or categorisation, food verdicts, vendor ranking, WhatsApp bot, PDF export, multi-campus | — |

**Cut order if time slips:** dashboard charts → photos → flagging → notification bell → repeat filters. **Never cut:** the golden workflow, role checks, worker-link security, reopen, meal alert, deploy.

**Feature freeze:** Mon 28 Dec 11 PM, or earlier once the golden workflow passes. After that: fixes, tests, docs, video.

---

## 2. Who owns what (this prevents conflicts)

| | Dev 1 "Report & Trace" | Dev 2 "Trust Loop" | Dev 3 "Staff Ops" | Dev 4 "Insight & Delivery" |
|---|---|---|---|---|
| Server `server/src/modules/` | `incidents/` | `community/`, `attachments/`, `resolution/` | `staff/`, `worker/` | `auth/`, `insights/`, `notifications/` |
| Web `web/src/features/` | `incidents/` | `community/`, `attachments/`, `resolution/` | `staff/`, `worker/` | `auth/`, `insights/` |
| Tests `server/test/` | `incidents/` | `community/` | `staff/` | `insights/` |
| Migrations `db/migrations/` | `1xx_*` | `2xx_*` | `3xx_*` | `4xx_*` |
| Docs | `docs/*/dev1*` | `docs/*/dev2*` | `docs/*/dev3*` | `docs/*/dev4*`, `README.md` |
| Extra | Repo, skeleton, video stitching | Video | Video | Deploy, seed, submission |
| Video | Yes | Yes | Yes | **No** |

**Hot files (nobody edits after the skeleton):** `package.json`, lockfile, `tsconfig*`, `vite.config.ts`, `server/src/app.ts`, `server/src/index.ts`, `server/src/core/**`, `shared/contract.ts`, `db/migrations/000_core.sql`, `server/test/factories.ts`, `web/src/App.tsx`, `web/src/main.tsx`, `web/src/lib/**`, `.env.example`, `.github/**`, `AGENTS.md`. To change one, see "Contract change" in the Git guide.
Exception: Dev 1 may harden `core/stateMachine.ts` (card D1-02) without changing its signature.

---

## 3. Stack and layout

TypeScript everywhere · Node 22 · Express · PostgreSQL (`pg`, plain SQL) · zod · React + Vite + react-router · vitest + supertest. **One `package.json`, one deployed service** (Express serves the built web app), one Neon Postgres database. No AI at runtime.

Libraries installed by the skeleton (nobody adds more): `express pg zod dotenv cookie-parser jsonwebtoken bcryptjs express-rate-limit multer react react-dom react-router-dom` and dev `typescript tsx vite @vitejs/plugin-react vitest supertest concurrently @types/*`.

```
server/src/{app.ts, index.ts, core/, modules/<area>/{routes.ts, service.ts, jobs.ts}}
server/test/{factories.ts, <area>/*.test.ts}
web/src/{App.tsx, main.tsx, lib/, features/<area>/}
shared/contract.ts
db/migrations/*.sql   scripts/{migrate.ts, reset.ts, seed.ts}
docs/{contract, research, decisions, readme-parts}/
```

Scripts: `npm run dev | build | start | test | check | db:migrate | db:reset | db:seed`. `check` = typecheck + tests.

`.env.example`:
```
DATABASE_URL=
TEST_DATABASE_URL=            # MUST be a different database; tests wipe it
SESSION_SECRET=change-me
JOB_SECRET=change-me
AUTH_STUB=1                   # local only. NEVER set in production
VITE_AUTH_STUB=1
APP_URL=http://localhost:5173
CLUSTER_MIN=3
CLUSTER_WINDOW_HOURS=3
CONFIRM_TIMEOUT_HOURS=48
WORKER_LINK_HOURS=24
```

---

## 4. State machine (the server alone decides)

States: `open, acknowledged, assigned, in_progress, waiting, awaiting_confirmation, verified_closed, closed_unverified, reopened`

| Action | From | To | Who | Needs |
|---|---|---|---|---|
| `acknowledge` | open, reopened | acknowledged | warden, admin | |
| `assign` | open, acknowledged, reopened, assigned, in_progress, waiting | assigned | warden, admin | meta.dueAt, meta.workerName |
| `start` | assigned, waiting | in_progress | worker, warden | |
| `need_part` | assigned, in_progress | waiting | worker, warden | reason, meta.reviewAt |
| `done` | assigned, in_progress, waiting | awaiting_confirmation | worker, warden | |
| `confirm` | awaiting_confirmation | verified_closed | reporter only | |
| `reopen` | awaiting_confirmation, closed_unverified | reopened | reporter only | reason; closed_unverified only within 7 days |
| `timeout` | awaiting_confirmation | closed_unverified | system | |
| `admin_close` | any not closed | closed_unverified | admin | reason |

"Worker done" is the `done` event; the ticket then waits for the resident. `reopen` adds 1 to `reopen_count` (2 or more shows "Escalated"). `admin_close` is the admin override and is never counted as verified. Severity changes priority and routing, never history.

```ts
// server/src/core/stateMachine.ts — the ONLY way to change status
applyTransition(client: PoolClient, input: {
  incidentId: string; action: Action; actor: Actor;
  expectedVersion?: number; reason?: string;
  meta?: { dueAt?: string; reviewAt?: string; workerName?: string };
}): Promise<IncidentRow>
// Actor = { id: string|null; role: 'resident'|'warden'|'admin'|'worker'|'system'; label: string }
// SELECT ... FOR UPDATE → check version (409 VERSION_CONFLICT) → check from-state (409 BAD_STATE)
// → check role/reporter (403) → check required fields (422)
// → UPDATE status, version+1 → INSERT incident_events → on 'done' notify() the reporter
// (key done:<incidentId>:<eventId>). Same transaction. Resident actor labels are "Resident", never a name.
```

---

## 5. Data model: `db/migrations/000_core.sql` (copy exactly)

```sql
create table users (
  id uuid primary key default gen_random_uuid(),
  name text not null, email text not null unique, password_hash text not null,
  role text not null check (role in ('resident','warden','admin')), block text
);
create table locations (
  id uuid primary key default gen_random_uuid(),
  block text not null, floor text, room text
);
create table messes (id uuid primary key default gen_random_uuid(), name text not null unique);
create table incidents (
  id uuid primary key default gen_random_uuid(),
  code serial unique,
  category text not null check (category in ('plumbing','electrical','internet','cleanliness','furniture','food','safety','other')),
  severity text not null default 'medium' check (severity in ('low','medium','high','severe')),
  description text not null check (char_length(description) between 5 and 1000),
  location_id uuid references locations(id),
  mess_id uuid references messes(id),
  meal text check (meal in ('breakfast','lunch','snacks','dinner')),
  occurred_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open','acknowledged','assigned','in_progress','waiting','awaiting_confirmation','verified_closed','closed_unverified','reopened')),
  owner_id uuid references users(id),
  due_at timestamptz, review_at timestamptz,
  created_by uuid not null references users(id),
  version int not null default 1,
  reopen_count int not null default 0,
  flagged boolean not null default false,
  idempotency_key text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (created_by, idempotency_key),
  check (category <> 'food' or (mess_id is not null and meal is not null))
);
create index on incidents (status, created_at);
create index on incidents (location_id, category, created_at);
create table incident_supporters (
  incident_id uuid references incidents(id), user_id uuid references users(id),
  created_at timestamptz not null default now(),
  primary key (incident_id, user_id)
);
create table incident_events (
  id bigserial primary key, incident_id uuid not null references incidents(id),
  actor_id uuid references users(id), actor_role text not null, actor_label text not null,
  action text not null, old_state text, new_state text, reason text,
  created_at timestamptz not null default now()
);
create index on incident_events (incident_id, created_at);
create function forbid_change() returns trigger language plpgsql as
$$ begin raise exception 'incident_events is append-only'; end $$;
create trigger events_append_only before update or delete on incident_events
  for each row execute function forbid_change();
create table assignments (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id),
  worker_name text not null, token_hash text not null unique,
  expires_at timestamptz not null, revoked_at timestamptz, first_opened_at timestamptz,
  created_by uuid not null references users(id), created_at timestamptz not null default now()
);
create table attachments (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents(id), uploader_id uuid not null references users(id),
  mime text not null, size int not null check (size <= 2097152), data bytea not null,
  created_at timestamptz not null default now()
);
create table safety_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('cluster','severe')),
  mess_id uuid references messes(id), meal text, service_date date,
  window_start timestamptz, window_end timestamptz,
  distinct_reporter_count int not null default 1,
  status text not null default 'open' check (status in ('open','acknowledged','resolved')),
  acknowledged_by uuid references users(id), acknowledged_at timestamptz, outcome text,
  created_at timestamptz not null default now()
);
create unique index one_live_cluster on safety_alerts (mess_id, meal, service_date)
  where kind = 'cluster' and status <> 'resolved';
create table alert_incidents (
  alert_id uuid references safety_alerts(id), incident_id uuid references incidents(id),
  primary key (alert_id, incident_id)
);
create table notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references users(id), incident_id uuid references incidents(id),
  body text not null, idempotency_key text not null unique,
  read_at timestamptz, created_at timestamptz not null default now()
);
```

---

## 6. Shared code and slots (all created by the skeleton)

### Server `core/`

| File | Exports |
|---|---|
| `db.ts` | `pool`, `withTx(fn)` |
| `auth.ts` | `signSession(userId)`, `requireAuth`, `requireRole(...roles)`; sets `req.user {id,name,role,block}`. Reads cookie `sid`; if `AUTH_STUB=1` and not production, also header `X-Demo-User: <email>` |
| `errors.ts` | `AppError(status, code, message)` + handler → `{error:{code,message}}` |
| `events.ts` | `events.on/emit('incident.created'\|'incident.supported'\|'incident.transitioned', {incidentId})`. Emit **after commit**; a failing listener is logged, never thrown |
| `notify.ts` | `notify(client, {recipientId, incidentId, body, key})` — duplicate key is ignored |
| `dto.ts` | `toIncidentDTO(row, viewer)`, `canView(viewer, incidentId)` (hides reporter and room) |
| `jobs.ts` | `runJobs()`; runs each module's `jobs.ts` export every 5 min and on `POST /api/jobs/tick` (header `X-Job-Secret`) |
| `limit.ts` | `limiter(max, windowMs)` |

Visibility: warden/admin see everything. A resident sees full detail only for incidents they reported or support. Others get a summary (category, block, floor, status, supporter count). Reporter identity is never shown to other residents or workers.

### `shared/contract.ts`

```ts
export type Role = 'resident'|'warden'|'admin';
export type Status = 'open'|'acknowledged'|'assigned'|'in_progress'|'waiting'|'awaiting_confirmation'|'verified_closed'|'closed_unverified'|'reopened';
export type Action = 'acknowledge'|'assign'|'start'|'need_part'|'done'|'confirm'|'reopen'|'timeout'|'admin_close';
export interface IncidentDTO {
  id:string; code:number; category:string; severity:string; description:string;
  locationId:string|null; locationText:string|null; messId:string|null; messName:string|null; meal:string|null;
  status:Status; version:number; dueAt:string|null; reviewAt:string|null; occurredAt:string; createdAt:string;
  ownerName:string|null; workerName:string|null; reporterName:string|null;
  supporterCount:number; isReporter:boolean; isSupporter:boolean; reopenCount:number; flagged:boolean;
}
export interface EventDTO { id:number; action:string; oldState:string|null; newState:string|null; actorLabel:string; actorRole:string; reason:string|null; createdAt:string; }
```

### Web slots (placeholders render `null` until the owner fills them)

| Component (in `web/src/features/`) | Props | Owner | Used by |
|---|---|---|---|
| `community/AffectedButton` | `{incident, onChanged()}` | Dev 2 | Dev 1 IncidentPage |
| `community/SimilarIssues` | `{category, locationId?, messId?, meal?}` | Dev 2 | Dev 1 ReportPage |
| `attachments/PhotoUploader` | `{onChange(files: File[])}` (collects and previews only) | Dev 2 | Dev 1 ReportPage |
| `attachments/uploadFiles.ts` | `uploadFiles(incidentId, files): Promise<void>` | Dev 2 | Dev 1, after create |
| `attachments/PhotoGallery` | `{incidentId}` | Dev 2 | Dev 1 IncidentPage |
| `resolution/ResidentActions` | `{incident, onChanged()}` | Dev 2 | Dev 1 IncidentPage |
| `staff/StaffActions` | `{incident, onChanged()}` | Dev 3 | Dev 1 IncidentPage |
| `insights/RepeatHistory` | `{locationId?, messId?, category}` | Dev 4 | Dev 1 IncidentPage |
| `insights/NotificationBell` | `{}` | Dev 4 | App header |

Web routes (registered by skeleton): `/login` D4 · `/` MyIncidents, `/report`, `/incidents/:id` D1 · `/staff` D3 · `/w` (worker) D3 · `/alerts`, `/dashboard` D4.
`web/src/lib/api.ts`: `api<T>(path, {method, body})` sends cookies, throws `ApiError{status,code,message}`; with `VITE_AUTH_STUB=1` it sends `X-Demo-User` from a small user switcher.

### Test factories `server/test/factories.ts`
`resetDb()`, `makeUser(role)`, `makeLocation()`, `makeMess()`, `makeIncident(overrides, {status})`, `makeAssignment(incidentId, {token})`, `asUser(agent, user)`. With `NODE_ENV=test` the server uses `TEST_DATABASE_URL`; `resetDb()` applies migrations and truncates. They insert rows directly, so **nobody needs another developer's endpoint to test**.

### Demo accounts (seed)
`resident1@demo.test` … `resident4@demo.test`, `warden@demo.test`, `admin@demo.test` · password `demo1234` · locations Block A/B · messes "North Mess", "South Mess".

---

## 7. API contract (all under `/api`)

| Method + path | Body → result | Who | Owner |
|---|---|---|---|
| POST `/auth/login`, `/auth/logout`; GET `/auth/me` | `{email,password}` → `{user}` | all | D4 |
| GET `/meta` | → `{locations, messes}` | any user | skeleton |
| POST `/incidents` | `{category,severity,description,locationId?,messId?,meal?,occurredAt?}` + header `Idempotency-Key` → `IncidentDTO` | resident | D1 |
| GET `/incidents?mine=1` | → `IncidentDTO[]` (reported or supported) | resident | D1 |
| GET `/incidents/:id`, `/incidents/:id/events` | → DTO / `EventDTO[]` | visibility rule | D1 |
| POST `/incidents/:id/admin-close` | `{reason,version}` | admin | D1 |
| GET `/similar?category&locationId&messId&meal` | → summaries (max 5) | resident | D2 |
| POST `/incidents/:id/support` | → `{supporterCount}` (idempotent) | resident | D2 |
| POST / GET `/incidents/:id/attachments`; GET `/attachments/:id` | multipart `photo` | visibility rule | D2 |
| POST `/incidents/:id/confirm`, `/reopen` | `{version, reason?}` | reporter | D2 |
| POST `/incidents/:id/flag` | `{reason}` | warden | D2 |
| GET `/staff/queue?status&category` | → DTOs + `relatedCount`, `ageHours`, `overdue` | warden | D3 |
| POST `/staff/incidents/:id/acknowledge` | `{version}` | warden | D3 |
| POST `/staff/incidents/:id/assign` | `{version,workerName,dueAt}` → `{incident, workerUrl}` (URL shown once) | warden | D3 |
| POST `/staff/incidents/:id/status` | `{version,action:start\|need_part\|done,reason?,reviewAt?}` | warden | D3 |
| POST `/staff/incidents/:id/revoke-link` | | warden | D3 |
| GET `/worker/task`; POST `/worker/task/action` | header `X-Worker-Token`; `{action,version,reason?,reviewAt?}` | token | D3 |
| GET `/alerts`; POST `/alerts/:id/ack`, `/resolve` | `{outcome}` | warden | D4 |
| GET `/insights/repeat?locationId&messId&category`; GET `/insights/dashboard` | | warden/admin (repeat: residents get counts only) | D4 |
| GET `/notifications`; POST `/notifications/:id/read` | | own | D4 |
| POST `/jobs/tick`; GET `/health` | | secret / public | skeleton |

---

## 8. Product rules

- **Cluster:** `category='food'`, same mess + meal, `occurred_at` within a 3-hour window, **distinct residents** (reporters + supporters) ≥ 3 → one `cluster` alert. Wording: "Multiple reports associated with this meal — review requested." The threshold is a prototype default, not a validated safety limit.
- **Severe:** `severity='severe'` on food or safety → immediate `severe` alert and warden notification.
- **Worker link:** `APP_URL/w#<token>`; token = 32 random bytes; only its SHA-256 is stored; the `#` part is not sent to server logs, the page sends it in a header. 24 h expiry, one ticket, revocable; reassigning or reopening revokes the old one. GET never changes status.
- **Photos:** JPEG/PNG/WebP, ≤ 2 MB, max 3; re-encoded in the browser (drops EXIF); server checks magic bytes; stored in Postgres; served only after a visibility check.
- **Time:** store UTC, show Asia/Kolkata.
- **Language:** facts, not verdicts: "3 reports received", never "food is contaminated". No public vendor ranking.

---

## 9. Messy cases (our 20 marks)

| Case | Behaviour | Owner |
|---|---|---|
| Double-tap / retry on submit | Idempotency-Key returns the same incident | D1 |
| Two staff edit at once | Version check → 409 "refresh" | D1, D3 |
| Warden edits or hides history | No delete endpoint; DB trigger blocks event changes; override needs a reason | D1 |
| Same fault reported many times | Similar suggestions + "Me too" counted once per resident | D2 |
| Spam / coordinated false reports | Rate limit, distinct accounts, warden flag; nothing auto-deleted | D2 |
| "Done" but not fixed | Reopen with reason; 2+ reopens escalates | D2 |
| Resident never answers | Reminder, then `closed_unverified` | D2 |
| Staff ignores ticket | Overdue badge, reminder, then admin notified; retry-safe | D3 |
| Worker link forwarded or old | One ticket, expiry, revoke, no personal data | D3 |
| Food cluster / one severe report | §8 | D4 |
| Retaliation fear | Identity hidden from residents/workers; say clearly wardens can see it | D1 (dto), D2 |
| Users do not check the app | In-app notifications; warden can share the worker link through WhatsApp; email is a stated limitation | D3, D4 |
| Medical emergency | Warning on the form: call campus emergency services | D1 |

---

## 10. Research and decisions (20 marks; start tonight)

The research so far is **desk research only**. Do not claim our campus has this problem until you ask.

| Who | Interviews |
|---|---|
| Dev 1 | 3 residents |
| Dev 2 | 3 residents |
| Dev 3 | 2 residents, 1 staff, 1 worker-link usability test (Mon evening) |
| Dev 4 | 2 residents, 1 staff |

Ask: last real hostel/mess issue? channel used? time to acknowledgement? outcome? did it repeat? did you know who owned it? Record in `docs/research/devN.md`:

| ID | Role | Recent issue | Channel | Ack delay | Outcome / repeat | OK to quote? |

Roles and anonymised notes only. Target gate: 6 of 10 describe a real failure; 1 staff confirms current intake; 1 worker updates in < 20 s. **If you miss a target, report the real numbers.**

Decision log (`docs/decisions/devN.md`): decision · why · alternative rejected. Team defaults to record: pilot block, severe definition, cluster window, 48 h confirm timeout, 24 h link expiry, data retention (prototype only).

---

## 11. Timeline (IST)

| When | Everyone |
|---|---|
| Sun 27, 8–10 PM | Dev 1 builds the skeleton (~90 min). Others: install tools, read this, run interviews. **This is the only wait.** |
| Sun 27, 10 PM | All clone; `npm run check` green; one small first PR each |
| Mon 28, morning | P0 cards. Dev 4 deploys the skeleton early |
| Mon 28, afternoon | P0 done, P1 cards |
| Mon 28, 9 PM | 30-min team run of the golden workflow on the live link |
| Mon 28, 11 PM | **Feature freeze** |
| Tue 29, 9–12 | Tests, fixes, docs, seed |
| Tue 29, 12–4 | Record and stitch video |
| Tue 29, 4–8 PM | README, smoke test, **submit by 8 PM** |

---

## 12. Video (4:30) — three recorders

| Seg | Time | Recorder | Shows |
|---|---|---|---|
| 1 | 0:00–0:40 | Dev 1 | The group-chat problem in two lines; resident reports a broken tap |
| 2 | 0:40–1:10 | Dev 2 | Second resident taps "I'm affected too"; photo |
| 3 | 1:10–2:00 | Dev 3 | Warden assigns + due time; worker opens link on phone, Started → Done |
| 4 | 2:00–2:40 | Dev 2 | Resident rejects the fix; reopened and escalated path; confirm vs unverified |
| 5 | 2:40–3:20 | Dev 3 | Three same-meal reports → "review requested" (synthetic data) |
| 6 | 3:20–3:55 | Dev 2 | Repeat history, dashboard, event timeline |
| 7 | 3:55–4:30 | Dev 1 | Architecture diagram, one edge case (two-tab 409), honest limits |

Totals: Dev 1 75 s + stitching · Dev 2 105 s · Dev 3 90 s. Dev 4 records nothing and does deploy, seed and submission instead.

**Recording rules:** live deployed app; 1080p; phone width for resident/worker; no personal data, keys or notification pop-ups; one voice-over per segment; export `segN.mp4`; put in a shared Drive folder. The seed (D4-07) gives every segment its own ready-made incident, so segments can be recorded in any order.

---

## 13. Submission and definition of done

Submit: documentation (workflow, users, why current tools fail, architecture) · public repo link · video link · live link + demo logins.

- [ ] New report appears in the warden queue with no manual step
- [ ] Worker can update only the assigned ticket with a valid token
- [ ] Resident rejects a fix and it visibly reopens
- [ ] Cluster uses distinct residents and can be acknowledged
- [ ] Every status change shows actor and time
- [ ] Tests: role limits, transitions, duplicate support, token expiry, cluster threshold
- [ ] `AUTH_STUB` off in production; live link works in a private window
- [ ] No dead buttons, fake toasts, placeholder charts or hand-edited DB rows
- [ ] Commits from all 4 accounts
- [ ] README discloses AI tools and credits libraries

---

## 14. Pitch and judge Q&A

**Pitch:** "A hostel issue starts as a message in a group. Submitting is easy; knowing who owns it, whether it keeps happening, and whether the fix worked is hard. Loopline turns scattered reports into one accountable incident: join instead of duplicating, assign with a due time, update from a link with no app, and only the resident can verify the fix. For mess reports it asks staff to review a same-meal pattern. It never labels food unsafe."

| Question | Answer |
|---|---|
| Just a complaint app? | Ticketing is baseline. We focus on related-report context, same-meal signal, no-app worker updates and resident-verified closure. |
| FretBox does this | It is a real, broader competitor. We test a narrower workflow and do not claim to replace it. |
| How do you know the problem exists here? | State the real interview counts. Never invent them. |
| Why 3 in 3 hours? | A configurable trigger for human review, not a safety threshold. |
| Coordinated false complaints? | Distinct accounts, rate limit, flag, labelled as reports; humans decide. |
| Why not WhatsApp? | Good for talking, weak as the record of ownership, status, permissions and closure. |
| Where is AI? | Not in the product. Rules are testable. AI never judges food safety or closes tickets. |
| 10× users? | Photos in Postgres break first (move to object storage), then in-process jobs (move to a worker), then missing pagination and indexes. |
| Business model? | Not validated. A one-hostel pilot first. |

Metrics on the dashboard are labelled **synthetic**. Never say "reduces time by 60%" or "prevents food poisoning".
