use backend::clock::ClockArgs;
use backend::duckdb_server::DuckdbServerArgs;
use backend::log::LogArgs;
use backend::{attachments, db, scanner, server};
use clap::{Args, Parser, Subcommand};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use tracing::error;

#[derive(Parser)]
#[command(name = "radiocrate-server")]
#[command(about = "A tool for managing audio file collections")]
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

    /// Start without running a full collection scan
    #[arg(long)]
    no_scan: bool,

    /// Port to listen on
    #[arg(short, long, default_value_t = 3000)]
    port: u16,

    /// The largest attachment taken in one upload, in megabytes (10^6 bytes)
    #[arg(long, value_name = "MB", default_value_t = attachments::DEFAULT_MAX_UPLOAD_MB)]
    max_upload_size: u64,

    #[command(flatten)]
    duckdb_server: DuckdbServerArgs,
}

fn get_collection_path(path_str: &String) -> Result<&Path, String> {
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

async fn run(command: Command) -> Result<(), Box<dyn std::error::Error>> {
    match command {
        Command::Scan(args) => {
            let (collection_path, db_dir, conn) = open_collection(&args.collection)?;
            scanner::scan(collection_path, &db_dir, &conn)?;
        }
        Command::Serve(args) => {
            let (collection_path, db_dir, conn) = open_collection(&args.collection)?;
            // Before the scan, which can take a while: a server that can't
            // start fails the launch at once, and clients can read during it.
            args.duckdb_server.start_if_enabled(&conn)?;
            if !args.no_scan {
                scanner::scan(collection_path, &db_dir, &conn)?;
            }
            server::serve(
                conn,
                collection_path.to_path_buf(),
                db_dir,
                max_upload_bytes(args.max_upload_size)?,
                args.port,
                args.duckdb_server.duckdb_server,
            )
            .await?;
        }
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
