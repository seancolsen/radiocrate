<p align="center">
  <img src="frontend/public/icons/logo.svg" alt="" width="160" />
</p>

<h1 align="center">RadioCrate</h1>

RadioCrate is a self-hosted music manager and streaming player for power users.

## How it works

- You deploy a **single binary** to a Linux server.
- RadioCrate **scans your music** files and serves a web application.
- You install the **PWA client** to manage and stream your music across all your devices.
- RadioCrate keeps **separate metadata** from your audio files, contained in a `.radiocrate` directory inside your collection.

## Features

- **Edit anything!** You own your data and can change any of it.
- **Query everything!** Use [Querydown](https://querydown.org/) to set up complex searches to create personal workflows around your music listening.
- **Add your own data:** Add fields, formulas, tables, and relationships to track more information about your music
- **High performance:** Search, view, and scroll through tens of thousands of tracks at near-instant speeds.
- **Power-user features:** Multiple tabs, command pallette, keyboard shortcuts
- **Robust data structure:** Handle multiple artists per track with different roles, handle multiple tracks per file.

## Limitations

RadioCrate does _not_:

- play music from streaming services
- write tags to audio files
- update its metadata when audio file tags change after being scanned
- work with Sonos speaker
- play music offline
- provide auth or multi user features
- speak protocols like speak Subsonic, DLNA or MPD
- find, recommend, or download music
- integrate with any third-party services such as MusicBrainz or Last.fm

_(Some of these features are planned though!)_

## System requirements

- Linux x86-64
    - Debian 12+
    - Ubuntu 22.04+
    - Fedora 35+
    - RHEL 9+
- At least 2GB RAM recommended

RadioCrate is a single binary file with the web app built in, so there's nothing else to install.

## Installation

### 1. Download the binary

```
curl -fLo radiocrate https://github.com/seancolsen/radiocrate/releases/latest/download/radiocrate-x86_64-linux
```

```
chmod +x radiocrate
```

```
sudo mv radiocrate /usr/local/bin/
```

Some commands you can do now:

- Get help

    ```
    radiocrate --help
    ```

- Start

    ```
    radiocrate serve /path/to/your/music
    ```

    This serves the app on port 3000. Stop it with Ctrl+C.


### 2. Configure a systemd service

This will keep RadioCrate running after your system restarts.

1. Create `/etc/systemd/system/radiocrate.service` with content like:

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

1. Start the service

    ```sh
    sudo systemctl daemon-reload
    sudo systemctl enable --now radiocrate
    ```

### 3. Configure HTTPS and auth

If you want to access the app over the internet, you'll need to set up HTTPS and an external auth service. Cloudflare Tunnels and Cloudflare Zero Trust are both free and easy to use. [More info](./docs/remote-access.md).

### 4. Install the PWA on each device

When browsing the app with Safari or Chrome you should see a button for **Install app** near the address bar or **Add to Home Screen** (potentially in the **Share** menu).

## Administration

With this systemd service, you can:

- View and follow the log

    ```
    journalctl -u radiocrate -f
    ```

- Restart, stop, start it:

    ```
    sudo systemctl restart radiocrate
    ```

    ```
    sudo systemctl stop radiocrate
    ```

    ```
    sudo systemctl start radiocrate
    ```

- Updating

    1. Stop RadioCrate.
    2. Back up the data folder. A new version may upgrade the database as it starts, and an older version can't be trusted to read it after that.
    3. Download the new binary over the old one.
    4. Start RadioCrate again.

    Browsers that have the app open will offer to reload into the new version.

## Where your data lives

RadioCrate only reads your music folder. It never changes a file, unless you delete a track in the app and choose to delete its audio file too.

Everything else (the database, album covers, attachments) lives in the `.radiocrate` directory within your collection — or another directory of your choosing if you pass `--db-dir`.

**Back up the radiocrate folder.** Your ratings, play history, playlists and edits are only there, never in your music files.

The database at `.radiocrate/radiocrate.db` is a DuckDB database. While the app is running, you can use a DuckDB 2.0+ client connect to it as long as you pass `--duckdb-server` at startup.

## Developing RadioCrate

See [DEVELOPMENT.md](DEVELOPMENT.md).

## License

[GPL-3.0](LICENSE)
