# Querying with DuckDB

RadioCrate keeps your library in a [DuckDB](https://duckdb.org) database. Only
one program can open a DuckDB file at a time, so while RadioCrate runs,
`duckdb .radiocrate/radiocrate.db` fails with `Could not set lock on file`, even
with `-readonly`. To query it anyway, start RadioCrate with `--duckdb-server`.
It then serves its database over DuckDB's Quack protocol, and the DuckDB CLI,
or any other DuckDB 2.0 client, can attach to it.

## 1. Start RadioCrate with the server on

Pick a token. Clients present it to connect, and it must be at least 4
characters long.

```sh
export RADIOCRATE_DUCKDB_TOKEN='a-long-random-string'
radiocrate serve /path/to/your/music --duckdb-server
```

Once it's up, the log says:

```text
… INFO  backend::duckdb_server: DuckDB server listening uri="quack:localhost:9494"
```

If you don't set `RADIOCRATE_DUCKDB_TOKEN`, RadioCrate makes up a new token on
every start and logs it on the next line (`generated a DuckDB server token …
token="…"`). Setting the variable keeps the token stable across restarts, and
out of the log.

The server listens on port 9494, DuckDB's default for Quack. Pass
`--duckdb-server-port <PORT>` for another. It only accepts connections from the
same machine.

## 2. Connect with the DuckDB CLI

Use the DuckDB CLI 2.0 or later (`duckdb --version`). In a second terminal,
start it with no database file:

```sh
duckdb
```

Then attach to RadioCrate and route your session there:

```sql
ATTACH 'quack:localhost:9494' AS radiocrate (TOKEN 'a-long-random-string');
CONNECT radiocrate;
```

From then on every statement runs inside RadioCrate, against the live
database:

```sql
SHOW TABLES;
SELECT title FROM track ORDER BY title LIMIT 10;
SELECT count(*) FROM play;
```

`DISCONNECT;` returns you to the CLI's own local, in-memory session. Without
`CONNECT` you can still reach the attached database by name, as in `FROM
radiocrate.track`.

The first time you attach, the CLI downloads DuckDB's `quack` extension, so
that once needs network access. So does the first start of a library with
`--duckdb-server`: RadioCrate keeps its extensions in the data folder's own
`extensions/` directory.

**Timestamps are UTC,** in plain `TIMESTAMP` columns. The CLI knows your time
zone, so `now()::timestamp` there is your local time: compare stored values
against `now() AT TIME ZONE 'UTC'` instead.

Writes you make this way show up in the app too. While the DuckDB server is on
and a device has the app open, RadioCrate checks every few seconds whether the
saved queries, playlists, presets, settings, shortcuts, field and table
settings, or the schema itself have changed, and tells every open device to
reload what did. Changes to other tables, such as tracks and albums, show up
when you refresh the page that lists them, as changes made in the app do.

## Save the token so you can skip the ATTACH

A persistent secret stores the token and the address, so connecting becomes a
single flag. Run this once in the CLI:

```sql
CREATE PERSISTENT SECRET radiocrate (
    TYPE quack,
    TOKEN 'a-long-random-string',
    SCOPE 'quack:localhost:9494'
);
```

After that you can connect from the shell, either interactively or for a single
query:

```sh
duckdb -connect quack:radiocrate
duckdb -connect quack:radiocrate -c "SELECT count(*) FROM track"
duckdb -connect quack:radiocrate -csv -c "SELECT name FROM artist ORDER BY name" > artists.csv
```

DuckDB keeps persistent secrets unencrypted under `~/.duckdb/stored_secrets/`.
If the token changes, run `DROP PERSISTENT SECRET radiocrate;` and create the
secret again.

## From another machine

The server only listens on localhost. To use it from elsewhere, forward the
port over SSH, then connect on your own machine exactly as above:

```sh
ssh -L 9494:localhost:9494 you@radiocrate-host
```

Don't open the port to the network. Quack serves plain HTTP on localhost, and
the token is the only thing protecting the database.

## Before you write anything

A connected client has the same SQL access RadioCrate has, including `INSERT`,
`UPDATE`, `DELETE` and DDL. Reading is always safe. Writing works, but keep
these in mind:

- **Leave RadioCrate's own tables and columns alone.** Its upgrades expect them
  as they left them, and a table you alter or drop can break the app or its
  next upgrade. Tables and columns you add are yours.
- **Writes can collide.** If you change rows while RadioCrate writes the same
  ones (during a scan, say), DuckDB rejects one of the two with a transaction
  conflict. That could be yours or the app's.
- **Writes aren't checkpointed at once.** RadioCrate checkpoints after each of
  its own writes, but a client's commits stay in the write-ahead log until
  DuckDB checkpoints on its own, RadioCrate next writes, or the app shuts down.
  They're durable either way.

## When it won't start

`--duckdb-server` stops RadioCrate at startup, with the reason in the log,
rather than run without the server you asked for:

- **The `quack` extension couldn't be loaded.** RadioCrate downloads it from
  `extensions.duckdb.org` the first time a library starts with the server on,
  so that start needs network access.
- **Another program answers on the port.** RadioCrate queries its own server
  once at startup, and stops if the answer comes from a different database or
  doesn't come at all. This usually means another DuckDB process is serving the
  same port. Choose a different one with `--duckdb-server-port`, and use that
  port in your `ATTACH` or secret.
