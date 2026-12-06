-- Tracking: whether a recipient opened the mail, clicked a link in it, and
-- (marked by hand) whether they bought the course.

-- Each recipient gets a random token, so the image and link addresses inside
-- an email cannot be guessed for anyone else. The table's own id is a
-- sequential number and must never travel in an email.
alter table recipients add column tracking_token uuid;
update recipients set tracking_token = gen_random_uuid();
alter table recipients alter column tracking_token set not null;
alter table recipients alter column tracking_token set default gen_random_uuid();
create unique index recipients_tracking_token_idx on recipients (tracking_token);

-- What the report shows at a glance; every load of the image and every click
-- is also kept below, whole.
alter table recipients
    add column opened_at timestamptz,
    add column open_count integer not null default 0,
    add column first_click_at timestamptz,
    add column click_count integer not null default 0,
    add column bought_at timestamptz;

create table recipient_events (
    id bigint generated always as identity primary key,
    recipient_id bigint not null references recipients (id) on delete cascade,
    kind text not null check (kind in ('open', 'click')),
    target_url text,
    user_agent text,
    occurred_at timestamptz not null default now()
);
create index recipient_events_recipient_idx on recipient_events (recipient_id, kind);

-- The address the image and links pointed at, remembered per campaign: a
-- campaign's report can then say truthfully whether that campaign was tracked,
-- even if the public address is set or changed later.
alter table campaigns add column tracking_origin text;
