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
