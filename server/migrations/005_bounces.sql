-- The bounce scanner remembers, per inbox, how far it has already looked for
-- "Message blocked" / "Undeliverable" notices.
alter table senders add column last_bounce_scan timestamptz;
