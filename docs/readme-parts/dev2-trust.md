## Trust and privacy

### Who can see what
| Viewer | Sees |
|---|---|
| Reporter | Full ticket, timeline and photos |
| Supporter ("I'm affected too") | Full ticket, timeline and photos, but not the reporter's name |
| Other residents | A summary: category, block, floor, status, supporter count and similar basic fields. No description, room, names or photos |
| Warden and admin | Everything, **including who reported** |
| Worker | Planned: a one-ticket link with no reporter identity. Not in the code yet |

### "I'm affected too"
- One count per resident per ticket, even with repeated or parallel taps.
- The reporter cannot support their own ticket. Closed tickets take no new support.
- Similar issues lists up to 5 open tickets from the last 14 days, same category and same block, or same mess and meal.

### Photos
- Up to 3 per ticket, added by the reporter or a supporter.
- The browser resizes each to JPEG (longest side 1600 px), which drops EXIF and GPS data.
- The server checks the file's first bytes, accepts only JPEG, PNG or WebP, and limits size to 2 MB.
- Photos are served only after a permission check, with `nosniff` and `no-store`.

### Verified closure
- "Done" from staff is a claim. Only the reporter can confirm it or reopen it with a reason.
- A reminder is sent after 24 hours. After 48 hours without an answer the ticket becomes `closed_unverified`, which does **not** mean fixed (times configurable).
- A ticket closed unverified can be reopened for 7 days.

### Abuse controls
- Per user: 30 support taps and 10 photo uploads per 10 minutes.
- A warden can flag a ticket with a reason. The flag is recorded in the timeline. Nothing is hidden or deleted.

### Honest limits
- Demo logins do not prevent fake or multiple accounts.
- Any resident can support a ticket and thereby read its description and photos.
- Wardens and admins can see the reporter's identity.
- The reporter and supporters can read the timeline, including a warden's flag reason.
- EXIF removal happens in the browser. A direct API upload could keep location data.
- A supporter can fill all 3 photo slots.
- Photos are stored in the database, which will not scale well.
- Rate-limit counters reset when the server restarts.
- The reminder and timeout job needs the server awake or an external tick.
- Loopline is not an emergency service.
