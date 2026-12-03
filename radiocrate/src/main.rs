use axum::Router;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use backend::clock::ClockArgs;
use backend::duckdb_server::DuckdbServerArgs;
use backend::log::LogArgs;
use backend::{attachments, changes, db, scanner, server};
use clap::{Args, Parser, Subcommand};
use rust_embed::Embed;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use tracing::{error, info, warn};

#[derive(Embed)]
#[folder = "../frontend/dist/"]
struct Assets;

/// This binary's version, for `--version` and for `app.version`:
/// `0.4.2 (abc1234 2026-12-03)`, the commit's short hash and date. `GIT_COMMIT`
/// is supplied by `build.rs`.
const VERSION: &str = concat!(env!("CARGO_PKG_VERSION"), " (", env!("GIT_COMMIT"), ")");

#[derive(Parser)]
#[command(name = "radiocrate")]
#[command(about = "RadioCrate — manage and play your audio collection")]
#[command(version = VERSION)]
struct Cli {
    // Ahead of the subcommand: clap's derive loses the subcommand if a
    // flattened `Args` is declared after it.
    #[command(flatten)]
    log: LogArgs,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Scan a collection into its database, then exit
    Scan(ScanArgs),

    /// Serve the web UI and API for a collection
    Serve(ServeArgs),
}

/// What every subcommand needs to know: which collection, and where its
/// database lives.
#[derive(Args)]
struct CollectionArgs {
    /// Path to the collection of audio files
    collection_path: String,

    /// Directory holding the database, created if missing (defaults to
    /// `.radiocrate` in the collection root)
    #[arg(long)]
    db_dir: Option<PathBuf>,

    #[command(flatten)]
    clock: ClockArgs,
}

#[derive(Args)]
struct ScanArgs {
    #[command(flatten)]
    collection: CollectionArgs,
}

#[derive(Args)]
struct ServeArgs {
    #[command(flatten)]
    collection: CollectionArgs,

    /// Address to listen on. The default takes connections on every network
    /// address of the machine; 127.0.0.1 takes only this machine's own, for
    /// when a reverse proxy here should be the only way in
    #[arg(long, value_name = "ADDR", default_value_t = IpAddr::V4(Ipv4Addr::UNSPECIFIED))]
    host: IpAddr,

    /// Port to listen on
    #[arg(short, long, default_value_t = 3000)]
    port: u16,

    /// The largest attachment taken in one upload, in megabytes (10^6 bytes)
    #[arg(long, value_name = "MB", default_value_t = attachments::DEFAULT_MAX_UPLOAD_MB)]
    max_upload_size: u64,

    #[command(flatten)]
    duckdb_server: DuckdbServerArgs,
}

fn get_collection_path(path_str: &str) -> Result<&Path, String> {
    let path = Path::new(path_str);
    if !path.exists() {
        return Err(format!("The path '{path_str}' does not exist."));
    }
    if !path.is_dir() {
        return Err(format!("The path '{path_str}' is not a directory."));
    }
    Ok(path)
}

/// `--max-upload-size`, in megabytes, as bytes.
fn max_upload_bytes(megabytes: u64) -> Result<u64, String> {
    megabytes
        .checked_mul(1_000_000)
        .ok_or_else(|| format!("--max-upload-size {megabytes} is too large"))
}

/// Resolves the collection path and opens its database, migrating it if needed.
/// Answers the collection's path, the database directory, and the connection.
fn open_collection(
    args: &CollectionArgs,
) -> Result<(&Path, PathBuf, db::Connection), Box<dyn std::error::Error>> {
    let collection_path = get_collection_path(&args.collection_path)?;
    let db_dir = args
        .db_dir
        .clone()
        .unwrap_or_else(|| db::default_db_dir(collection_path));
    let conn = db::get_db(&db_dir, &args.clock)?;
    Ok((collection_path, db_dir, conn))
}

/// The content type to serve `path` as.
///
/// `mime_guess` covers everything the build emits except the manifest, whose
/// `.webmanifest` extension it doesn't know; browsers want
/// `application/manifest+json` there.
fn content_type(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, ext)| ext) {
        Some("webmanifest") => "application/manifest+json",
        _ => mime_guess::from_path(path)
            .first_raw()
            .unwrap_or("application/octet-stream"),
    }
}

/// How long a browser may reuse `path` without asking.
///
/// Everything under `assets/` is emitted by Vite with a content hash in its file
/// name (`index-BsXt-K9s.js`), so those URLs are immutable by construction: a
/// changed file gets a new name and the old name is never reused. They can be
/// cached hard and forever.
///
/// Everything else keeps a stable URL across builds and must be revalidated.
/// `no-cache` still lets the browser keep its copy; it just has to ask, which
/// costs one conditional request and usually returns 304. `sw.js` is the one
/// that must not be gotten wrong — a browser reusing a cached service worker
/// never learns a new one exists, which disables the whole update mechanism.
/// See `specs/2026-08-pwa-updates/plan.md`.
fn cache_control(path: &str) -> &'static str {
    if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

/// The frontend build embedded in this binary, as recorded by the frontend build
/// in `build-id.txt` (see `frontend/vite.config.ts`). Reported over
/// `app.version` so a running client can tell whether it came from this binary.
///
/// A missing file means the embedded `frontend/dist` was produced by a build
/// that predates the build-id plugin, which is a packaging fault rather than a
/// stale client. Falling back to the sentinel makes the check fail *open* — the
/// client skips the comparison instead of reporting itself permanently out of
/// date over a problem the user can't act on — and the warning puts the real
/// fault where whoever built the binary will see it.
fn embedded_build_id() -> String {
    Assets::get("build-id.txt")
        .and_then(|file| String::from_utf8(file.data.to_vec()).ok())
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| {
            warn!(
                "no build-id.txt in the embedded frontend; client update \
                 detection is disabled. Rebuild with `cargo xtask build-release`."
            );
            backend::DEV_BUILD_ID.to_string()
        })
}

async fn static_handler(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let asset_path = if path.is_empty() { "index.html" } else { path };

    // Unknown paths fall back to the shell so the app's own routing gets them —
    // but as `text/html`, not as whatever the requested extension implied. A
    // missing `.png` served as HTML-labelled-`image/png` is just a broken image
    // the browser can't explain.
    let (asset_path, file) = match Assets::get(asset_path) {
        Some(file) => (asset_path, file),
        None => match Assets::get("index.html") {
            Some(file) => ("index.html", file),
            None => return StatusCode::NOT_FOUND.into_response(),
        },
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type(asset_path)),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control(asset_path)),
    );
    if asset_path == "sw.js" {
        // Lets the worker control the whole origin regardless of where it's
        // served from. It's at the root here, so this is belt and braces — but
        // it costs nothing, and moving the file later would otherwise silently
        // narrow the scope.
        headers.insert(
            HeaderName::from_static("service-worker-allowed"),
            HeaderValue::from_static("/"),
        );
    }
    (headers, file.data).into_response()
}

/// Serves the API and the embedded frontend for a collection.
async fn serve(args: ServeArgs) -> Result<(), Box<dyn std::error::Error>> {
    let (collection_path, db_dir, conn) = open_collection(&args.collection)?;
    // The server doesn't scan as it starts: a new collection's first scan is
    // started from the onboarding page, and later ones from the Settings menu
    // (or `radiocrate scan`).
    args.duckdb_server.start_if_enabled(&conn)?;
    let state = server::app_state(
        conn,
        collection_path.to_path_buf(),
        db_dir,
        max_upload_bytes(args.max_upload_size)?,
        embedded_build_id(),
        VERSION.to_string(),
    );
    // Before the server takes requests: unreferenced attachments, then every
    // 24 hours; then the dimensions of images uploaded before they were read.
    attachments::start_collection(&state);
    attachments::backfill_dimensions(&state);
    if args.duckdb_server.duckdb_server {
        changes::watch_outside_writes(&state);
    }

    let app = Router::new()
        .nest("/api", server::router(state))
        .fallback(static_handler)
        // Outermost, so each request is logged once — the static fallback
        // included, which is where a broken PWA deploy shows up.
        .layer(axum::middleware::from_fn(server::log_requests));

    let addr = SocketAddr::new(args.host, args.port);
    let listener = tokio::net::TcpListener::bind(addr).await?;
    info!(%addr, version = VERSION, "listening");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn run(command: Command) -> Result<(), Box<dyn std::error::Error>> {
    match command {
        Command::Scan(args) => {
            let (collection_path, db_dir, conn) = open_collection(&args.collection)?;
            scanner::scan(
                collection_path,
                &db_dir,
                &conn,
                &scanner::ScanProgress::default(),
            )?;
        }
        Command::Serve(args) => serve(args).await?,
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    cli.log.init();

    // Reported through the logger rather than by returning `Err` from `main`,
    // which would print a bare `Error: …` — no timestamp, no level, and a
    // multi-line `DuckDB` message spread over as many lines as it likes.
    match run(cli.command).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            error!(error = e.as_ref(), "fatal");
            ExitCode::FAILURE
        }
    }
}
