-- The emailer is a standalone app. Nothing is brought across from any other
-- system, so what only existed for that is removed: the list of "removed"
-- addresses that kept a sync from bringing inboxes back, the columns that
-- recorded where an inbox was imported from, and the memory of the last sync.
drop table if exists removed_senders;

alter table senders
    drop column if exists source,
    drop column if exists crm_id,
    drop column if exists crm_owner,
    drop column if exists source_token_hash;

delete from settings where key = 'last_sender_sync';
