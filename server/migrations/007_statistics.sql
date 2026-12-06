-- Statistics over several campaigns at once. A campaign can carry two things
-- the statistics combine it by:
--
--   group_name   the people it went to, as the sender names them ("Pages 1-3",
--                "SPED teachers, MA"): something only the sender knows;
--   template_id  the template its email started from.

alter table campaigns
    add column if not exists group_name text,
    add column if not exists template_id uuid references templates (id) on delete set null;
