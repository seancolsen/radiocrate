-- When the collection was last scanned: one row, rewritten by each scan as it
-- completes (`BATCH_SQL` in backend/src/scanner/staging.rs), in the same
-- transaction as what the scan found. No row means the collection has never
-- been scanned: the server reads that at startup, and a new library's client
-- shows its onboarding page, with the first scan, instead of the app.
--
-- A library from before this was scanned at every server start, so one that
-- has files has been scanned. It's given the time its last file was added,
-- which is the latest a scan is known to have found something.
create table app.last_scan (
  last_scan timestamp not null   -- UTC, as every timestamp here
);

insert into app.last_scan (last_scan)
select max(added) from main.file having count(*) > 0;
