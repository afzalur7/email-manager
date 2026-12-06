-- Inboxes the user removed on purpose.
--
-- An address leaves this table when its inbox is added back by hand, or when
-- the user brings the removed inboxes back. The table itself is dropped again
-- in 006_standalone.sql, once nothing is brought in from elsewhere.
create table removed_senders (
    email        text primary key,
    removed_at   timestamptz not null default now()
);
