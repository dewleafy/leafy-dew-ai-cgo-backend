-- ONE-TIME repair of settlement dates saved with day and month swapped (Amazon.in writes day.month.year,
-- the old code read it as month.day.year, so "06.10.2026" was saved as 10 June instead of 6 October).
-- ALREADY RUN on 2026-12-04 (420 rows, backup in amazon_sp_settlements_backup_dates). Kept for the record.
-- Run ONLY together with merging the date fix (branch fix-settlement-dates): the fix changes how new
-- settlement line IDs are built, so existing rows must be repaired first or the next sync duplicates them.
-- Safe order: 1) run STEP 1 (backup) 2) run STEP 2 (repair) 3) merge and deploy the fix 4) run STEP 3 (check).

-- STEP 1: backup
create table if not exists amazon_sp_settlements_backup_dates as select * from amazon_sp_settlements;
alter table amazon_sp_settlements_backup_dates enable row level security;

-- STEP 2: repair dates from Amazon's original text kept in raw_payload, and rewrite the line ID to match.
create or replace function pg_temp.dmy(t text) returns timestamptz language sql immutable as $$
  select case when t ~ '^\d{1,2}\.\d{1,2}\.\d{4}' then
    (to_timestamp(regexp_replace(t, '^(\d{1,2})\.(\d{1,2})\.(\d{4}).*$', '\3-\2-\1') || coalesce(' ' || substring(t from '\d{1,2}:\d{2}:\d{2}'), ' 00:00:00'), 'YYYY-MM-DD HH24:MI:SS') at time zone 'utc') at time zone 'utc'
  end $$;
with fixed as (
  select id, settlement_line_id, posted_date old_posted,
    pg_temp.dmy(raw_payload->>'posted-date') new_posted,
    pg_temp.dmy(raw_payload->>'settlement-start-date') new_start,
    pg_temp.dmy(raw_payload->>'settlement-end-date') new_end,
    pg_temp.dmy(raw_payload->>'deposit-date') new_deposit
  from amazon_sp_settlements)
update amazon_sp_settlements s set
  posted_date = coalesce(f.new_posted, s.posted_date),
  settlement_start_date = coalesce(f.new_start, s.settlement_start_date),
  settlement_end_date = coalesce(f.new_end, s.settlement_end_date),
  deposit_date = coalesce(f.new_deposit, s.deposit_date),
  settlement_line_id = case when f.old_posted is not null and f.new_posted is not null
    then replace(s.settlement_line_id, to_char(f.old_posted at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS".000Z"'), to_char(f.new_posted at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS".000Z"'))
    else s.settlement_line_id end
from fixed f where f.id = s.id;

-- STEP 3: check - all dates should now fall in October 2026 for the first sync.
select min(posted_date), max(posted_date), min(settlement_start_date), max(deposit_date) from amazon_sp_settlements;
