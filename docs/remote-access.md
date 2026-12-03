# Remote access and installing the app

RadioCrate is a web app. You can use it in a browser tab, or install it to a
home screen, dock or app launcher, where it runs in its own window with its own
icon, starts without waiting on the network, and drives the lock screen,
notification shade and headset buttons during playback.

## Why HTTPS

Browsers only install apps, run service workers and offer some other features
on a **secure context**: a page served over `https://`, or from
`http://localhost`. A bare LAN address like `http://192.168.1.20:3000` is
neither: the app works there in a browser tab, but can't be installed.

RadioCrate doesn't do HTTPS itself, since every installation has its own
hostname. Put something in front of it that does. Nothing RadioCrate serves
names a host, so it needs no configuration whichever you choose:

- **[Tailscale Serve](https://tailscale.com/kb/1312/serve):** with HTTPS
  enabled for your tailnet, `tailscale serve --bg 3000` serves RadioCrate at
  `https://<machine>.<tailnet>.ts.net` to your own devices only. The tailnet is
  the login.
- **[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)**
  pointed at `http://localhost:3000`, with
  [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/)
  for the login. Cloudflare handles the certificate, and nothing on your
  network is opened to the internet.
- **[Caddy](https://caddyserver.com)**, or any reverse proxy, which can get and
  renew Let's Encrypt certificates by itself. If it's reachable from the
  internet, put a login in front (Authelia, oauth2-proxy, …).

RadioCrate has no login of its own, and listens on every network address of the
machine. If the proxy runs on the same machine and is meant to be the only way
in, start RadioCrate with `--host 127.0.0.1`.

## A login in front: let the manifest through

Login layers based on cookies (Cloudflare Access, Authelia, oauth2-proxy and
the like) all work, but the app's manifest needs one thing the rest of the page
doesn't. Browsers fetch `manifest.webmanifest` **without cookies** by default,
so the login layer sees an anonymous request, redirects it to a login page on
another origin, and the browser rejects that as a CORS error. RadioCrate asks
for the manifest with credentials (`crossorigin="use-credentials"`), which
fixes that. Two things to expect:

- **Chrome doesn't offer to install.** Check the browser's Network tab for the
  icon requests. Some login layers block those too, and Chrome needs at least
  one icon of 144 px or larger to install.
- **A launch after your login expires shows the app, but nothing loads.** The
  installed app starts without touching the network, so only its requests to
  the server fail. Reload to get sent to the login page.

## Installing

- **Android (Chrome):** ⋮ → *Install app* (or *Add to Home screen*).
- **iPhone and iPad (Safari):** Share → *Add to Home Screen*. Safari is the only
  browser on iOS that can do this.
- **Desktop Linux, Windows and macOS (Chrome or Edge):** the install icon in the
  address bar, or ⋮ → *Cast, save and share* → *Install page as app*.

## What works offline

Only the app itself: its page, code, styles and icons. That's what makes it
start instantly, and it means opening the app away from the server shows the
real app rather than a browser error page.

Your library and your music are **not** kept on the device. Without a reachable
server, the app opens but can't load or play anything.

## Updates

When you update RadioCrate on the server, an installed app downloads the new
version in the background. It doesn't take over in the middle of what you're
doing: a bar at the bottom says a new version is ready, and reloads into it when
you choose.
