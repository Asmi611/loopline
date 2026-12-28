# Dev 1 decisions

| Decision | Why | Alternative rejected |
|---|---|---|
| Prototype for one hostel pilot | Keeps the workflow small and testable | Multi-campus setup |
| Server state machine decides status | Only allowed roles can make allowed moves | Client sets any status |
| Append-only events | History cannot be edited through the app | Editable history |
| Optimistic locking with a version number | A stale update is rejected instead of overwriting | Last write wins |
