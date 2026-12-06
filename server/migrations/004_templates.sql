-- The app's own email templates. A template made here belongs to this app
-- alone and can be changed and removed freely.

create table templates (
    id uuid primary key default gen_random_uuid(),
    name text not null check (name <> ''),
    subject text not null default '',
    body text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
