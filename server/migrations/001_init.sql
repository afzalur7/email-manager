-- Email Manager's own data. Lives in its own database, never in the people
-- database, which this app only reads.

-- ── Sender inboxes ────────────────────────────────────────────────────────
create table senders (
    id                 uuid primary key default gen_random_uuid(),
    email              text not null unique,
    from_name          text,
    provider           text not null check (provider in ('gmail', 'outlook', 'smtp')),
    source             text not null default 'manual' check (source in ('crm', 'manual')),

    -- Only history: dropped again in 006_standalone.sql
    crm_id             uuid,
    crm_owner          text,

    -- Credentials, encrypted with data/secret.key
    secret_enc         text,
    source_token_hash  text,
    smtp_host          text,
    smtp_port          integer,
    smtp_secure        boolean,
    smtp_user          text,
    token_enc          text,            -- cached access token for gmail / outlook

    daily_limit        integer not null default 150 check (daily_limit > 0),
    enabled            boolean not null default true,
    status             text not null default 'unverified' check (status in ('unverified', 'ok', 'error')),
    error_message      text,
    last_verified_at   timestamptz,

    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now()
);

-- Counters per inbox per day. `capped` is set when the provider itself says
-- the mailbox has nothing left to send today.
create table sender_daily (
    sender_id  uuid not null references senders(id) on delete cascade,
    day        date not null,
    sent       integer not null default 0,
    failed     integer not null default 0,
    capped     boolean not null default false,
    primary key (sender_id, day)
);

-- ── Campaigns and their queue ─────────────────────────────────────────────
create table campaigns (
    id              uuid primary key default gen_random_uuid(),
    name            text not null,
    status          text not null default 'draft'
                    check (status in ('draft', 'sending', 'paused', 'completed', 'cancelled')),

    -- Templates; merge tags are filled in per recipient at send time
    subject         text not null,
    body            text not null,

    -- Rotation order, as the user picked the senders
    sender_ids      uuid[] not null,
    min_delay_sec   integer not null check (min_delay_sec >= 1),
    max_delay_sec   integer not null check (max_delay_sec >= min_delay_sec),
    check_mx        boolean not null default true,

    total           integer not null default 0,
    sent            integer not null default 0,
    failed          integer not null default 0,
    skipped         integer not null default 0,

    rotation_index  integer not null default 0,
    last_sender_id  uuid,

    -- next_send_at: pacing. The earliest the next email may go out.
    -- wait_until / wait_reason: the queue cannot proceed right now
    --   (daily_limit | rate_limit | no_senders | backoff).
    next_send_at    timestamptz,
    wait_until      timestamptz,
    wait_reason     text,

    created_at      timestamptz not null default now(),
    started_at      timestamptz,
    paused_at       timestamptz,
    finished_at     timestamptz,
    updated_at      timestamptz not null default now()
);

create index campaigns_sending_idx on campaigns (coalesce(started_at, created_at)) where status = 'sending';

-- One row per email to send. Everything needed to send is copied in here, so
-- the worker never has to read the people database while a campaign runs.
create table recipients (
    id                  bigint generated always as identity primary key,
    campaign_id         uuid not null references campaigns(id) on delete cascade,
    seq                 integer not null,
    entity_type         text not null check (entity_type in ('candidate', 'contact')),
    entity_id           uuid not null,
    name                text,
    email               text not null,
    school_name         text,
    merge_data          jsonb not null,

    status              text not null default 'pending'
                        check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
    skip_reason         text,
    sender_id           uuid references senders(id) on delete set null,
    subject             text,
    attempts            integer not null default 0,
    last_error          text,
    next_attempt_at     timestamptz,
    sent_at             timestamptz,
    provider_message_id text,

    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    unique (campaign_id, seq)
);

create index recipients_pending_idx on recipients (campaign_id, seq) where status = 'pending';
create index recipients_status_idx on recipients (campaign_id, status, seq);
create index recipients_sender_stats_idx on recipients (campaign_id, sender_id, status);
create index recipients_email_sent_idx on recipients (email) where status = 'sent';

-- ── Addresses that must not be mailed again ───────────────────────────────
create table suppressions (
    email        text primary key,
    reason       text not null,       -- rejected | manual
    detail       text,
    campaign_id  uuid references campaigns(id) on delete set null,
    created_at   timestamptz not null default now()
);

create table settings (
    key         text primary key,
    value       jsonb not null,
    updated_at  timestamptz not null default now()
);
