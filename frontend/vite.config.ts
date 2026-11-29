import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import Icons from "unplugin-icons/vite";

/** The name of the build-id file within `dist/`. */
const BUILD_ID_FILE = "build-id.txt";

/**
 * Identifies this frontend build, so a running client can tell whether it came
 * from the binary currently serving it.
 *
 * The id goes two places: a `__BUILD_ID__` constant compiled into the bundle,
 * and `dist/build-id.txt`, which `rust-embed` bakes into the binary — the
 * release build does the frontend first (`cargo xtask build-release`), so the
 * embedded copy is always the one belonging to the embedded client. The server
 * reports it over `app.version` and the client compares it against its own, so
 * the two differ exactly when the client is stale. No git needed at runtime, and
 * no way for the two to drift.
 *
 * The short commit hash mirrors `radiocrate/build.rs`, which keeps a release
 * built from a clean checkout reproducible. A dirty tree — or no git at all —
 * falls back to a timestamp, which is what makes successive rebuilds
 * distinguishable while iterating.
 */
function buildId(): string {
  const git = (args: string[]): string | null => {
    try {
      return execFileSync("git", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      // No git, not a checkout, or a detached//broken repo — all the same here.
      return null;
    }
  };
  const hash = git(["rev-parse", "--short", "HEAD"]);
  if (hash === null) return `dev-${Date.now()}`;
  const dirty = git(["status", "--porcelain"]);
  return dirty === null || dirty === "" ? hash : `${hash}-dev-${Date.now()}`;
}

const BUILD_ID = buildId();

/**
 * Writes {@link BUILD_ID} to `dist/build-id.txt`.
 *
 * Emitted as a Rollup asset rather than written straight to disk so it lands
 * with the rest of the bundle — in particular *before* `vite-plugin-pwa` scans
 * `dist/` to build its precache manifest, which is why the plugin sits ahead of
 * `VitePWA` below.
 */
function buildIdFile(): Plugin {
  return {
    name: "radiocrate:build-id-file",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: BUILD_ID_FILE,
        source: BUILD_ID,
      });
    },
  };
}

/**
 * Serves the dev harness's canned attachments (`src/dev/harness/attachments/`)
 * as the backend would serve their content and thumbnails, for the pages the
 * harness loads. The harness's stub backend patches `fetch`, which an `<img>`
 * never goes through, so the pictures of its stories come from here. A
 * thumbnail of any size is the picture itself, a PNG where the server makes an
 * AVIF: the stories are about the field and the grid, not the encoder. The
 * booklet, a PDF, has no thumbnail (`415`, naming its type), and the attachment
 * that's gone has no content (`404`). Only for a request from `harness.html`,
 * and only for the fixture's ids (`ATTACHMENT_IDS` in
 * `src/dev/recordFixture.ts`): anything else goes on to the proxied backend,
 * as ever.
 */
function harnessAttachments(): Plugin {
  const files: Record<string, string> = {
    ["c0ffee".padEnd(64, "0")]: "cover.png",
    ["5ca1ab1e".padEnd(64, "0")]: "wide.png",
  };
  const booklet = "b00c1e7".padEnd(64, "0");
  const gone = "dead".padEnd(64, "0");
  return {
    name: "radiocrate:harness-attachments",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const match =
          /^\/api\/attachments\/([0-9a-f]{64})\/(content|thumbnail)\b/.exec(
            req.url ?? "",
          );
        if (!match || !(req.headers.referer ?? "").includes("/harness.html")) {
          next();
          return;
        }
        const [, id, route] = match;
        if (id === gone) {
          res.statusCode = 404;
          res.end();
          return;
        }
        if (id === booklet && route === "thumbnail") {
          res.statusCode = 415;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ mime: "application/pdf" }));
          return;
        }
        const file = files[id];
        if (!file) {
          next();
          return;
        }
        res.setHeader("Content-Type", "image/png");
        res.end(
          readFileSync(
            fileURLToPath(
              new URL(`./src/dev/harness/attachments/${file}`, import.meta.url),
            ),
          ),
        );
      });
    },
  };
}

export default defineConfig({
  plugins: [
    harnessAttachments(),
    react(),
    // React Compiler (auto-memoization). It compiles only what it infers to be
    // a component or hook, so the framework-free modules pass through untouched.
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(), // Tailwind v4 — no PostCSS/config file needed
    // Build-time icon inlining: each `~icons/*` import becomes a React SVG
    // component (through SVGR) filled with `currentColor`. No runtime font
    // fetch (CSP/offline safe).
    Icons({ compiler: "jsx", jsx: "react" }),
    buildIdFile(),
    VitePWA({
      strategies: "generateSW",
      registerType: "prompt", // mirror old SW: wait, don't auto-activate
      manifest: false, // keep the hand-tuned static manifest (public/)
      workbox: {
        navigateFallback: "/index.html",
        // Paths the SW must never answer from precache. `/api/` because those
        // are API calls, and `/cdn-cgi/` because that is the reserved namespace
        // an authenticating reverse proxy in front of us (Cloudflare Access)
        // serves its login and callback endpoints from. Swallowing the callback
        // is fatal and silent: the proxy authenticates the browser, redirects it
        // back to set its session cookie, the SW answers that navigation out of
        // the precache instead, the cookie is never set, and the client is left
        // permanently unable to complete a login it keeps being sent to.
        navigateFallbackDenylist: [/^\/api\//, /^\/cdn-cgi\//],
        // The change stream (`/api/events`) is left out: a response that lasts
        // as long as the page is open has no business passing through the
        // worker.
        runtimeCaching: [
          {
            urlPattern: /^\/api\/(?!events(?:$|[?#]))/,
            handler: "NetworkOnly",
          },
        ],
        // The build id is read off disk by the server, never fetched by the
        // browser, so precaching it would only add a dead cache entry.
        globIgnores: [BUILD_ID_FILE],
      },
    }),
  ],
  // Compiled into the bundle so the client knows which build it is. See
  // `buildId` above.
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  // The generated API client is a sibling directory (raw TS, no build step),
  // consumed through this alias. Regenerate it with `cargo xtask gen-api`.
  resolve: {
    alias: {
      "api-client": fileURLToPath(
        new URL("../api-client/src/index.ts", import.meta.url),
      ),
    },
  },
  build: {
    outDir: "dist",
    target: "esnext",
    // Three vendor chunks beside the app's own code, so no one chunk carries the
    // whole bundle: React (with its scheduler), Apache Arrow (with the
    // flatbuffers and tslib it's built on), and CodeMirror (the Querydown
    // editors, with the Lezer and style-mod packages it's built on and the
    // tiny utilities it pulls in). All of them still load at startup —
    // this is about chunk size and caching, not lazy loading: a release that
    // changes only the app leaves the vendor chunks' hashes, and so the service
    // worker's precached copies of them, as they were.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
            {
              name: "arrow",
              test: /[\\/]node_modules[\\/](apache-arrow|flatbuffers|tslib)[\\/]/,
            },
            {
              name: "codemirror",
              test: /[\\/]node_modules[\\/](@codemirror|@lezer|style-mod|w3c-keyname|crelt|@marijn)[\\/]/,
            },
          ],
        },
      },
    },
  },
  // In dev, Vite serves the app on its own port while the backend API runs on
  // :3000. Proxy /api so client code stays origin-relative in every environment.
  server: { proxy: { "/api": "http://localhost:3000" } },
});
