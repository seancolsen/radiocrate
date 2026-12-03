# RadioCrate

RadioCrate organizes and plays the music files you own. Run it on a machine at
home, point it at your music folder, and use it from a web browser on any
device: your laptop, your phone, the computer that's plugged into your speakers.

Your library is a database, and RadioCrate lets you treat it like one. Rate
tracks, keep a history of every play, and ask questions like "four-star tracks I
haven't played this year". Save the query, and its answer keeps up as you
listen.

## Is it right for you?

RadioCrate is a good fit if you:

- **keep your music as files** (FLAC, MP3, Ogg, Opus, M4A, WAV, AIFF and more),
  and want to stream them to your own devices.
- **have a Linux machine that stays on**: a home server, a NAS, an old desktop.
  It needs to be x86-64 for now.
- **are the only listener,** or your household is happy to share one library.
- **like to tinker with your data.** RadioCrate is at its best when you want to
  slice your library in ways a regular player doesn't let you.

What you get:

- **A web app** that installs on your phone or desktop like a native one, with
  lock-screen and headset controls.
- **Ratings, play history, playlists and saved queries.** Find things with plain
  text, or write queries in [Querydown](https://querydown.org), a compact query
  language that compiles to SQL.
- **Editing in the app.** Fix titles, artists and albums without touching your
  files. Add your own columns and tables (a "mood", where you bought an album)
  and attach images or documents to records.
- **Album covers**, found in your album folders and in your files' tags.
- **A timeline editor** to trim a track, or split one long file into several
  tracks.
- **Lower-bandwidth streaming:** lossless files can be sent as Opus to save data
  on a phone.
- **SQL access.** The library is a [DuckDB](https://duckdb.org) database, and
  you can [query it with the DuckDB CLI](docs/duckdb-clients.md) while the app
  runs.

It's probably **not** right for you if you:

- **want a streaming service.** RadioCrate plays only the files you already
  have. It doesn't find or recommend new music.
- **need user accounts.** There's no login. Anyone who can reach RadioCrate can
  play, edit and delete. See [Keeping it private](#keeping-it-private).
- **expect RadioCrate to follow your tagger.** RadioCrate reads a file's tags
  once, when it first finds the file. After that, RadioCrate's library is the
  record, and you edit it in the app. Retagging a file later doesn't change what
  RadioCrate shows, and RadioCrate never writes tags back to your files.
- **use other music apps** that speak Subsonic, DLNA or MPD. RadioCrate has its
  own web app and nothing else.
- **want offline playback.** The app has to reach your server to play anything.

RadioCrate is young, and built by one person for their own listening. Expect
some rough edges, and [back up](#where-your-data-lives) its data.

## Install

You need an x86-64 Linux machine with glibc 2.34 or later (Debian 12, Ubuntu
22.04, Fedora 35, RHEL 9 or anything newer). RadioCrate is a single file with
the web app built in, so there's nothing else to install.

### 1. Download it

Get `radiocrate-x86_64-linux` from the
[latest release](https://github.com/seancolsen/radiocrate/releases/latest), or:

```sh
curl -fLo radiocrate https://github.com/seancolsen/radiocrate/releases/latest/download/radiocrate-x86_64-linux
chmod +x radiocrate
sudo mv radiocrate /usr/local/bin/
radiocrate --version
```

### 2. Start it

```sh
radiocrate serve /path/to/your/music
```

Then open `http://<your-server>:3000` in a browser. The first time, RadioCrate
offers to scan your music folder, and shows its progress. A big collection takes
a while. When you add music later, re-scan from the Settings menu.

Stop it with Ctrl+C.

### 3. Keep it running

To start RadioCrate with the machine, give it a systemd service. Save this as
`/etc/systemd/system/radiocrate.service`, with your own user name and music
folder:

```ini
[Unit]
Description=RadioCrate
After=network-online.target
Wants=network-online.target

[Service]
User=your-user-name
ExecStart=/usr/local/bin/radiocrate serve /path/to/your/music
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now radiocrate
journalctl -u radiocrate -f   # to follow its log
```

### Options

`radiocrate serve <music folder>` takes:

| Option | Default | |
| --- | --- | --- |
| `--port <PORT>`, `-p` | `3000` | The port to listen on. |
| `--db-dir <DIR>` | `.radiocrate` in the music folder | Where to keep RadioCrate's data. |
| `--max-upload-size <MB>` | `100` | The largest attachment you can upload. |
| `--log-level <LEVEL>` | `info` | `error`, `warn`, `info`, `debug` or `trace`. |
| `--duckdb-server` | off | Let DuckDB clients connect. See [Querying with DuckDB](docs/duckdb-clients.md). |

`radiocrate scan <music folder>` scans without starting the server, and exits
when it's done. `radiocrate --help` lists everything.

## Where your data lives

RadioCrate only reads your music folder. It never changes a file, unless you
delete a track in the app and choose to delete its audio file too.

Everything else (the database, album covers, attachments) goes in one folder,
`.radiocrate` inside your music folder unless you pass `--db-dir`. Use
`--db-dir` if your music folder is read-only, or if you'd rather keep the two
apart:

```sh
radiocrate serve /path/to/your/music --db-dir ~/radiocrate-data
```

**Back up that folder.** Your ratings, play history, playlists and edits are
only there, never in your music files.

## Updating

1. Stop RadioCrate.
2. Back up the data folder. A new version may upgrade the database as it starts,
   and an older version can't be trusted to read it after that.
3. Download the new binary over the old one, as in [Install](#1-download-it).
4. Start RadioCrate again.

Browsers that have the app open will offer to reload into the new version.

## Keeping it private

RadioCrate has **no login**, and it listens on every network address of the
machine. Anyone who can reach its port can play your music, change your library
and delete files. Keep it on your home network, and don't forward its port from
your router.

Browsers also hold back some features from a page served over plain HTTP from
an address other than `localhost`. At `http://192.168.1.20:3000` you can't
install the app, and some actions fail. So to use RadioCrate from your phone, or
from away from home, put it behind HTTPS. A few ways to do that:

- **[Tailscale](https://tailscale.com):** `tailscale serve --bg 3000` gives you
  an HTTPS address that only your own devices can reach.
- **[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  with Cloudflare Access,** if you have a domain on Cloudflare. It handles the
  certificate and the login.
- **[Caddy](https://caddyserver.com)** in front of RadioCrate, if you already
  run a reverse proxy. Add a login (Authelia, oauth2-proxy, …) if it's reachable
  from the internet.

[Remote access and installing the app](docs/remote-access.md) has the details,
including the one thing a login proxy needs to let through.

## Installing the app

Once RadioCrate is served over HTTPS:

- **Android (Chrome):** ⋮ → *Install app* (or *Add to Home screen*).
- **iPhone and iPad (Safari):** Share → *Add to Home Screen*.
- **Desktop (Chrome or Edge):** the install icon in the address bar.

## Developing RadioCrate

See [DEVELOPMENT.md](DEVELOPMENT.md).

## License

[GPL-3.0](LICENSE)
