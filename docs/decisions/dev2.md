# Dev 2 decision log — Trust Loop

Decisions taken from the Blueprint defaults. Update this file when a team decision changes.

Built = in the code now. Planned = agreed for a later card, not built yet.

| # | Status | Decision | Why | Alternative rejected |
|---|---|---|---|
| 1 | Planned | Confirm timeout is 48 hours (`CONFIRM_TIMEOUT_HOURS=48`) from the latest `done` event. After half (24 h) the reporter gets one reminder. After 48 h the system closes the incident as `closed_unverified`. | Two days covers a weekend without leaving a worker's "done" claim open forever. Silence is not proof of a fix. | Closing on `done` (Blueprints says worker "Done" is only a claim). A 7-day timeout (too slow for a hostel issue). |
| 2 | Built | Only the reporter may `confirm` or `reopen`. Supporters get 403. | The reporter owns the complaint and can say if the fix worked. Supporters only add signal of impact. | Any resident who supports the ticket (a supporter did not see the original problem). Wardens or admins (creates a conflict of interest; admin has `admin_close`). |
| 3 | Built | Reopen from `closed_unverified` is allowed only within 7 days. Reopen from `awaiting_confirmation` has no time limit. Reopen needs a reason and adds 1 to `reopen_count`. | The incident is still fresh enough to fix. A reason is part of the audit record. Two or more reopens show "Escalated". | Unlimited reopen (stale tickets come back months later). Reopen with no reason (timeline becomes useless). |
| 4 | Planned | Photos: JPEG, PNG or WebP only, checked by magic bytes. Max 2 MB per file, max 3 per incident. Re-encoded in the browser to drop EXIF/GPS. Stored in Postgres. Served only after a visibility check. | Limits keep the database small for a prototype. Magic bytes cannot be faked by renaming a file. Re-encoding removes location data before it reaches the server. | Trusting the filename or MIME type. Storing photos in object storage (extra service for a prototype). |
| 5 | Planned | Anonymity limits: reporter identity is hidden from other residents and from workers. Wardens and admins can see it. The reporter is **not** anonymous to staff. | Staff need the reporter to ask questions and to detect abuse. Residents need protection from retaliation. The UI says clearly that staff can see who reported. | Hiding the reporter from wardens too (blocks follow-up and abuse handling). Claiming full anonymity (not true, and unsafe to promise). |
| 6 | Planned | "Me too" support is counted once per resident per incident, and the reporter cannot support their own incident. Closed incidents cannot get new support. | Prevents double counting and coordinated inflation from one account. | Counting every tap (one person can inflate the count). |
| 7 | Planned | A flag from a warden only marks the incident and writes an event. Nothing is hidden or deleted. | Keeps the audit trail. A human decides what to do. | Auto-deleting flagged incidents (can erase a real problem). |
