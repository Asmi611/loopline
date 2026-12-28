# Dev 4 — Smoke Test & Abuse Checklist (D4-08)

Run these checks in a **private/incognito browser window** on the deployed live URL (`APP_URL`) before submission.

## A. 15-Step Golden Workflow Smoke Test

1. **Health check:** Open `GET <APP_URL>/api/health` → expect `{"ok":true}`.
2. **Stub disabled in UI:** Open `<APP_URL>/login` → confirm the "Stub user" switcher is **not** visible.
3. **Resident login:** Sign in as `resident1@demo.test` / `demo1234` → redirects to `/`.
4. **Emergency notice:** Open `/report` → confirm the "not an emergency service" warning is visible.
5. **Report issue:** Submit a new plumbing incident in Block B → redirects to `/incidents/:id` with status `open`.
6. **Repeat history:** On `/incidents/:id`, confirm `RepeatHistory` renders 90-day context for Block B plumbing (from seeded history).
7. **Idempotency:** Reload/re-submit or double-tap submit on `/report` → no duplicate incident is created.
8. **Supporter ("I'm affected too"):** In a second private window, sign in as `resident2@demo.test`, open the same incident (or via Similar Issues) and click **"I'm affected too"** → supporter count increments by 1; clicking again does not double-count.
9. **Warden queue & assign:** Sign in as `warden@demo.test` → redirects to `/staff`; acknowledge and assign the incident with a worker name and due time → copy the generated one-time worker link (`<APP_URL>/w#<token>`).
10. **Worker update (no login):** Open `<APP_URL>/w#<token>` in a clean private tab → tap **Start** (`in_progress`), then **Done** (`awaiting_confirmation`). Confirm no reporter name is shown to the worker.
11. **In-app notification:** Back in `resident1@demo.test` window, check `NotificationBell` → shows unread notification for `done`; clicking it marks it read and opens the incident.
12. **Resident reopen & confirm:** As `resident1@demo.test`, test **Reopen** with a reason (status → `reopened`, `reopenCount` increments), or **Confirm** on the seeded `awaiting_confirmation` incident (status → `verified_closed`).
13. **Same-meal alert:** As `resident4@demo.test`, submit a 3rd `food` report for **North Mess / lunch / today** (joining the 2 seeded reports) → alert is created.
14. **Alerts page:** As `warden@demo.test`, open `/alerts` → see *"Multiple reports associated with this meal — review requested"* with `distinctReporterCount: 3`, click **Acknowledge**, then **Resolve** with an outcome.
15. **Dashboard:** As `warden@demo.test`, open `/dashboard` → confirm **"Synthetic demo data"** banner, metrics, and CSS bars load cleanly with no console errors.

## B. Production Security & Abuse Checks

Run against `<APP_URL>` (replace `https://your-app.onrender.com`):

1. **Job tick requires `X-Job-Secret`:**
   ```bash
   curl -i -X POST https://your-app.onrender.com/api/jobs/tick
   ```
   Expected: `403` (`FORBIDDEN`) — never `200`.

2. **`X-Demo-User` header is ignored in production:**
   ```bash
   curl -i -H "X-Demo-User: admin@demo.test" https://your-app.onrender.com/api/auth/me
   ```
   Expected: `401` (`UNAUTHENTICATED`).

3. **Resident cannot access staff, alerts, or dashboard APIs:**
   Sign in as `resident1@demo.test` (save cookie `sid`) and call:
   - `GET /api/staff/queue` → `403`
   - `GET /api/insights/alerts` → `403`
   - `POST /api/insights/alerts/<id>/ack` → `403`
   - `GET /api/insights/dashboard` → `403`
   - `POST /api/notifications/<other-users-id>/read` → `404`
