-- Track numbers become fractional.
--
-- One audio file can hold several tracks, each with its own stretch of the file
-- (`track.start_position` / `end_position`), which the timeline manager lets the
-- user mark out. Dividing track 12 of an album in two leaves no whole number for
-- the second half, so `track_number` becomes a DOUBLE: the halves can be 12.1
-- and 12.2 and still sort between 11 and 13.
--
-- A DOUBLE rather than a REAL because the frontend reads numbers as 64-bit
-- floats: a REAL 12.1 arrives as 12.100000381469727.
--
-- An ALTER, not a rebuild: the table keeps every column the user has added to it
-- (see "Locked tables and columns" in CLAUDE.md). Every UTINYINT is a DOUBLE, so
-- the conversion can't fail on any row.

alter table track alter column track_number set data type double;
