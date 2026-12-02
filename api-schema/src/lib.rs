//! The shared wire contract between `RadioCrate`'s backend and its generated
//! TypeScript client.
//!
//! Every request/response type that crosses the `POST /api/rpc` boundary is
//! defined here exactly once, so the backend (which `use`s these structs in
//! [`crate`]-consuming code like `backend::rpc`) and the client generator
//! (`cargo xtask gen-api`, which reads [`type_decls`] and [`METHODS`]) can never
//! drift apart.
//!
//! # The two casings
//!
//! The Rust code stays `snake_case` (the server's idiom, and what the DB columns
//! and SQL use); the *wire* is `camelCase`. Each struct carries
//! `#[serde(rename_all = "camelCase")]`, so serde renames the fields only at
//! (de)serialization — the transformation lives on the server, at the boundary.
//! `ts-rs` reads that same serde attribute (its default `serde-compat` feature),
//! so the generated `.ts` types match the wire exactly and the client needs no
//! conversion of its own.
//!
//! Because serde's `rename_all` renames only *declared* struct fields, the DML
//! method's free-form maps — keyed by *database column names* (see
//! `backend::dml`) — pass through verbatim with no special handling. DML's TS
//! types aren't modeled here; the generator emits them as a static block.

use serde::{Deserialize, Serialize};
use ts_rs::{Config, TS};

pub mod locked;

/// Which kind of row a [`Source`] wraps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SourceKind {
    Query,
    Playlist,
}

/// A saved source — a query or a playlist — as exchanged over the wire. See
/// migration 0006.
///
/// `id` is the `source` row's own id, which is how the frontend names a source
/// everywhere (tabs, the explorer, ordering, `last_play`). The wrapped row is
/// reached through `query_id` or `playlist_id`, exactly one of which is set
/// (matching `kind`); no code may assume either equals `id`. `definition` is
/// that wrapped row's.
///
/// Timestamps are i64 epoch seconds and are authored by the frontend, as is its
/// place in the explorer tree: `parent` is the containing [`SourceFolder`]'s id
/// (`None` at the top level, stored as `source.source_folder`) and `position`
/// orders it among its siblings — folders and sources alike.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub kind: SourceKind,
    pub name: String,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub modified_at: i64,
    #[ts(type = "number")]
    pub last_play: i64,
    pub definition: String,
    pub parent: Option<String>,
    pub position: i32,
    pub query_id: Option<String>,
    pub playlist_id: Option<String>,
}

/// A folder in the explorer's tree of sources. It holds sources and other
/// folders, and sits in its own `parent` at `position`, exactly as a [`Source`]
/// does. See migrations 0005 and 0006.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceFolder {
    pub id: String,
    pub name: String,
    pub parent: Option<String>,
    pub position: i32,
}

/// Which table a [`Placement`] moves a row of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TreeItemKind {
    Source,
    Folder,
}

/// One explorer-tree item's new place: its parent folder (`None` at the top
/// level) and its position among that folder's children.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub kind: TreeItemKind,
    pub id: String,
    pub parent: Option<String>,
    pub position: i32,
}

/// Params for `source.arrange`: every item whose place in the tree changed. They
/// are written together, in one transaction, so the tree is never seen half
/// rearranged.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceArrangeParams {
    pub placements: Vec<Placement>,
}

/// Params for `folder.rename`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FolderRenameParams {
    pub id: String,
    pub name: String,
}

/// Params for `folder.delete`. Only the folder row goes: its contents are the
/// caller's to move out first (with `source.arrange`), or they are left naming a
/// parent that no longer exists — which reads as the top level.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FolderDeleteParams {
    pub id: String,
}

/// How a filter's text is read: as Querydown, or as basic text, words the
/// frontend turns into Querydown search terms before compiling. Its values are
/// spelled as `app.preset.filter_strategy` stores them (migration 0021), which is
/// also how a query's stored definition spells its filter's strategy.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum FilterStrategy {
    #[default]
    Querydown,
    BasicText,
}

impl FilterStrategy {
    /// The value as the database stores it.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            FilterStrategy::Querydown => "querydown",
            FilterStrategy::BasicText => "basic_text",
        }
    }

    /// A stored value. Anything unrecognised reads as Querydown.
    #[must_use]
    pub fn from_stored(value: &str) -> Self {
        match value {
            "basic_text" => FilterStrategy::BasicText,
            _ => FilterStrategy::Querydown,
        }
    }
}

/// A saved query-section preset as exchanged over the wire. The `section` is one
/// of `filter`/`sort`/`display` and the `definition` is a raw Querydown fragment
/// (or, for a filter whose `filter_strategy` is basic text, the words typed);
/// all three are opaque to the backend. A sort or display preset's
/// `filter_strategy` means nothing, and stays `querydown`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub base_table: String,
    pub section: String,
    pub definition: String,
    pub filter_strategy: FilterStrategy,
    pub is_default: bool,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub modified_at: i64,
}

/// A user override for a command's keyboard shortcut. `chord` is `None` when the
/// command is explicitly unbound. See `settings.keybinding` in migration 0002.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Keybinding {
    pub command_id: String,
    pub chord: Option<String>,
}

/// One user-customized setting: an opaque string `value` stored under a string
/// `key`. See `settings.settings` in migration 0004.
///
/// The backend never interprets either field. Which keys exist, what a value
/// means, and what the default is when no row exists all live in the frontend
/// (`frontend/src/state/settings.ts`), so a row is present only for a setting
/// the user has changed and deleting it restores the default.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Setting {
    pub key: String,
    pub value: String,
}

/// The `build_id` a server reports when it embeds no frontend of its own — the
/// standalone dev server, which serves its client from Vite instead. A client
/// seeing this must skip the staleness comparison entirely rather than conclude
/// it is out of date, since there is no embedded build to be out of date
/// against. See [`AppVersion`].
pub const DEV_BUILD_ID: &str = "dev";

/// What the running server is, as reported by `app.version`.
///
/// `build_id` identifies the frontend build embedded in this binary (read from
/// `build-id.txt` in the embedded assets — see `frontend/vite.config.ts`), and
/// is the field that matters: a client compares it against the id compiled into
/// its own bundle, and the two differ exactly when the client running is not the
/// one this binary serves. The exception is [`DEV_BUILD_ID`], which means "don't
/// compare". `server_version` is the binary's own version string, for display
/// only — never for staleness decisions, since a rebuild at the same commit
/// leaves it unchanged.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppVersion {
    pub build_id: String,
    pub server_version: String,
}

/// The collection the server was started against, as reported by
/// `app.collection`. Neither path can change while the server runs: a
/// different collection or database directory takes a restart.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppCollection {
    /// The collection's folder, as an absolute path on the server.
    pub path: String,
    /// The database directory, as an absolute path on the server: `.radiocrate`
    /// in the collection unless `--db-dir` named another.
    pub db_dir: String,
    /// Whether the collection has ever been scanned (`app.last_scan` has its
    /// row). A library that hasn't is *new*: its client shows the onboarding
    /// page, which runs the first scan, instead of the app. Read once at
    /// startup, and set when a scan completes.
    pub scanned: bool,
}

/// What a scan is doing, in the order it does it. See `scanner::progress`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ScanPhase {
    /// Walking the collection's folders for audio files. `done` counts the
    /// files found so far; there's no `total`.
    Finding,
    /// Matching each file to the library, and reading a new file's tags.
    /// `done` of `total` files.
    Reading,
    /// Looking for each new album's cover. `done` of `total` albums.
    Covers,
    /// Writing what was found to the database. No count.
    Saving,
}

/// Where the server's scan stands, from `collection.scan_progress`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ScanState {
    /// No scan has run since the server started.
    Idle,
    Running,
    Done,
    Failed,
}

/// The latest scan's progress, from `collection.scan_progress`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub state: ScanState,
    /// The phase it's in, while it runs; the last one it was in, after.
    pub phase: Option<ScanPhase>,
    /// How much of the phase is done: files found, files read, or albums
    /// looked at (see [`ScanPhase`]).
    #[ts(type = "number")]
    pub done: u64,
    /// How much the phase has to do, when it's known.
    #[ts(type = "number | null")]
    pub total: Option<u64>,
    /// Whether the scan looks for new albums' covers, so has a `covers` phase.
    pub covers: bool,
    /// Milliseconds since the scan started, or that it took, once it's over.
    #[ts(type = "number")]
    pub elapsed_ms: u64,
    /// Milliseconds since the phase started.
    #[ts(type = "number")]
    pub phase_elapsed_ms: u64,
    /// The audio files the scan found, once it's found them all.
    #[ts(type = "number | null")]
    pub files: Option<u64>,
    /// The tracks and albums it added, once it's done.
    #[ts(type = "number | null")]
    pub new_tracks: Option<u64>,
    #[ts(type = "number | null")]
    pub new_albums: Option<u64>,
    /// Why it failed, when it did.
    pub error: Option<String>,
}

/// Params for `query.delete`. The `id` is the query's *source* id: the source
/// row goes, then the query it wraps.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct QueryDeleteParams {
    pub id: String,
}

/// Params for `source.record_play`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceRecordPlayParams {
    pub id: String,
    #[ts(type = "number")]
    pub last_play: i64,
}

/// Params for `source.rename`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceRenameParams {
    pub id: String,
    pub name: String,
}

/// Params for `source.update_definition`: the `definition` lands on whichever
/// row (query or playlist) the source wraps, and `modified_at` on the source.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceUpdateDefinitionParams {
    pub id: String,
    pub definition: String,
    #[ts(type = "number")]
    pub modified_at: i64,
}

/// Params for `preset.update`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PresetUpdateParams {
    pub id: String,
    pub name: String,
    pub definition: String,
    pub filter_strategy: FilterStrategy,
    pub is_default: bool,
    #[ts(type = "number")]
    pub modified_at: i64,
}

/// The user's choice about whether one of the app's built-in presets is applied
/// by default, which the preset itself can't hold: it lives in the frontend's
/// code (`query/builtIns/presets.ts`), and its id (`builtin:<table>/<section>/
/// <slug>`) names no row. A built-in with no such row is a default when its
/// code says so. See `app.built_in_preset_default` (migration 0026).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BuiltInPresetDefault {
    pub id: String,
    pub is_default: bool,
}

/// Params for `preset.built_in_default.set`: each built-in's choice, written
/// over whatever was there, all in one transaction.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PresetBuiltInDefaultSetParams {
    pub defaults: Vec<BuiltInPresetDefault>,
}

/// Params for `preset.delete`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PresetDeleteParams {
    pub id: String,
}

/// Params for `keybinding.delete`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingDeleteParams {
    pub command_id: String,
}

/// Params for `setting.delete`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SettingDeleteParams {
    pub key: String,
}

/// Which field of a table's record editor form a [`FieldMetadataRow`] is about:
/// the `field` union of `metadata.field`. See migrations 0010, 0012 and 0014.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FieldRef {
    /// The field standing for this column.
    ColumnName(String),
    /// The field listing the records that reference this one.
    MultiLink(MultiLink),
    /// The field showing the results of the `contextual_query` with this id.
    ContextualQuery(String),
    /// The field showing the value of the table's computed column of this name:
    /// one of the app's own, or a row of `metadata.computed_column`.
    ComputedColumn(String),
}

/// The records of `related_table_name` that reference a record through their
/// `fk_column_name`: what a [`FieldRef::MultiLink`] field lists.
///
/// `related_table_name` is the table as the app names it, as a preset's
/// `base_table` does: alone in `main` (`credit`), by its schema in another
/// (`/app/playlist_track`). The related table can be in any schema, whatever
/// the schema of the table whose form lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MultiLink {
    pub related_table_name: String,
    pub fk_column_name: String,
}

/// One row of `metadata.field`: what the user has customized about one field of a
/// table's record editor form. Each null column is "the app's": what the
/// frontend's built-ins set for the field (`frontend/src/query/builtIns/fields.ts`),
/// or failing that, the form's default (visible, in its default place, embedded
/// records as the form generates them). A row with nothing left to override is
/// deleted.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FieldMetadataRow {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub field: FieldRef,
    /// `None` is the app's: visible, unless a built-in hides the field.
    pub visible: Option<bool>,
    /// A sort key. The user's keys are the table's order once any is set, and
    /// the app's are set aside.
    pub order: Option<f64>,
    /// Querydown for the display section of the query behind the field's embedded
    /// records. `None` goes by the app's, or by what the form generates.
    pub display: Option<String>,
    /// Querydown for the sorting section of that query, likewise.
    pub sorting: Option<String>,
}

/// Params for `metadata.field.set_visible`. `None` goes back to the app's.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFieldSetVisibleParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub field: FieldRef,
    pub visible: Option<bool>,
}

/// A field's new sort key, within one `metadata.field.set_order` call.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FieldOrder {
    pub field: FieldRef,
    pub order: f64,
}

/// Params for `metadata.field.set_order`: every sort key that changes in
/// `table_name` because of one rearrangement, applied in one transaction.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFieldSetOrderParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub orders: Vec<FieldOrder>,
}

/// Params for `metadata.field.reset_order`: the table whose fields go back to
/// the app's order, every sort key of the user's on it set aside.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFieldResetOrderParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
}

/// Params for `metadata.field.set_display`. `None` goes back to the app's, or
/// to what the form generates.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFieldSetDisplayParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub field: FieldRef,
    pub display: Option<String>,
}

/// Params for `metadata.field.set_sorting`. `None` goes back to the app's, or
/// to what the form generates.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFieldSetSortingParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub field: FieldRef,
    pub sorting: Option<String>,
}

/// One row of `metadata.computed_column`: a computed column the user has defined
/// for a table, or their expression for one of the app's own. See migration 0014.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ComputedColumnRow {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub name: String,
    /// Querydown: what the column computes. `None` goes by the app's expression,
    /// for one of its own columns.
    pub expression: Option<String>,
}

/// Params for `metadata.computed_column.rename`. The column's field metadata is
/// renamed with it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataComputedColumnRenameParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub name: String,
    pub new_name: String,
}

/// Params for `metadata.computed_column.delete`. The column's field metadata
/// goes with it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataComputedColumnDeleteParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub name: String,
}

/// One row of `metadata.custom_comparison`: a custom comparison the user has
/// defined on a table, or their condition for one of the app's own. See migration
/// 0015.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CustomComparisonRow {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub name: String,
    /// Querydown: the condition, `@x` standing for the value compared. `None`
    /// goes by the app's condition, for one of its own comparisons.
    pub expression: Option<String>,
}

/// Params for `metadata.custom_comparison.rename`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataCustomComparisonRenameParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub name: String,
    pub new_name: String,
}

/// Params for `metadata.custom_comparison.delete`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataCustomComparisonDeleteParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub name: String,
}

/// One row of `metadata.table`: what the user has customized about one table as a
/// whole. A table with no row is visible, in its default place, and goes by the
/// app's defaults for all of its Querydown. See migration 0013.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TableMetadataRow {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub visible: bool,
    pub order: Option<f64>,
    /// The condition a bare string searches the table's records with.
    pub default_text_search: Option<String>,
    /// The condition a link to the table compares a linked record with.
    pub linked_record_comparison: Option<String>,
    /// The sorting section of the record picker's query on the table.
    pub record_picker_sorting: Option<String>,
    /// The display section of that query.
    pub record_picker_display: Option<String>,
}

/// Params for `metadata.table.set_visible`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataTableSetVisibleParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub visible: bool,
}

/// A table's new sort key, within one `metadata.table.set_order` call.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TableOrder {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub order: f64,
}

/// Params for `metadata.table.set_order`: every sort key that changes because of
/// one rearrangement, applied in one transaction.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataTableSetOrderParams {
    pub orders: Vec<TableOrder>,
}

/// Which of a table's Querydown columns of `metadata.table` a
/// [`MetadataTableSetQuerydownParams`] sets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TableQuerydownSetting {
    DefaultTextSearch,
    LinkedRecordComparison,
    RecordPickerSorting,
    RecordPickerDisplay,
}

/// Params for `metadata.table.set_querydown`. `None` goes back to the app's
/// default.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MetadataTableSetQuerydownParams {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
    pub setting: TableQuerydownSetting,
    pub text: Option<String>,
}

/// One column of a [`TableSummary`]: what `DuckDB`'s `SUMMARIZE` counts in it. Its
/// type isn't repeated here: introspection has it, under the name the schema
/// gives it rather than `SUMMARIZE`'s spelled-out one (an enum's every value).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSummary {
    pub name: String,
    /// How many different values the column holds, not counting NULL. An
    /// estimate (`approx_unique`), so it can be a little off on a large table.
    #[ts(type = "number")]
    pub approx_unique: i64,
    /// The share of rows holding NULL, from 0 to 100. Absent for a table with no
    /// rows, where there's no share to take.
    pub null_percentage: Option<f64>,
}

/// One table as `table.summarize` reports it: how many rows it holds, and the
/// statistics of each of its columns, in column order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TableSummary {
    /// The schema the table is in, by name: `main` for the app's own tables.
    pub schema: String,
    pub name: String,
    #[ts(type = "number")]
    pub row_count: i64,
    pub columns: Vec<ColumnSummary>,
}

/// The table a column links to: a row of `metadata.relationship`, which says
/// the column holds the primary key of a record there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    /// The schema of the table, by name: `main` for the app's own tables.
    pub schema_name: String,
    pub table_name: String,
}

/// Which kind of constraint a [`DdlOperation`] adds or drops.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ConstraintKind {
    PrimaryKey,
    Unique,
}

/// One change to the database's structure, as the `ddl` method takes it. Every
/// one names its table by `schema_name` (`main` for the app's own) and
/// `table_name`.
///
/// What's locked can't be changed (see [`locked`]): a locked table can't be
/// renamed or dropped, a locked column can't be renamed, altered or dropped,
/// and a constraint that covers a locked column can't be added or dropped. A
/// column can be added to any table.
///
/// The app's records about a table or column follow it: a rename carries its
/// relationships, its field and table settings, its computed columns, custom
/// comparisons, contextual queries and presets along, and a drop takes them
/// with it (but for presets, which stay to be read). Querydown that names what
/// was renamed or dropped isn't rewritten here: the request carries the
/// frontend's rewrites of it ([`DdlParams::rewrites`]).
///
/// The last four aren't changes to the catalog but to the app's own records,
/// and so aren't checked against the locks: a computed column or a custom
/// comparison renamed or deleted, in the same transaction as the rewrites of
/// the Querydown that names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DdlOperation {
    /// A new table, with one column: `id`, a `UUID` primary key, as the app's
    /// own tables have.
    CreateTable {
        schema_name: String,
        table_name: String,
    },
    RenameTable {
        schema_name: String,
        table_name: String,
        new_name: String,
    },
    DropTable {
        schema_name: String,
        table_name: String,
    },
    AddColumn {
        schema_name: String,
        table_name: String,
        column_name: String,
        /// The column's type, as SQL spells it: `TEXT`, `DECIMAL(10, 2)`,
        /// `INTEGER[]`. Left out for a column with a `link`, which takes the
        /// type of the key it holds.
        data_type: Option<String>,
        /// Whether the column refuses NULL. Records already in the table get
        /// the `default`, so a table with any needs one.
        not_null: bool,
        /// A SQL expression: `0`, `'unknown'`, `now()`.
        default: Option<String>,
        link: Option<LinkTarget>,
    },
    RenameColumn {
        schema_name: String,
        table_name: String,
        column_name: String,
        new_name: String,
    },
    DropColumn {
        schema_name: String,
        table_name: String,
        column_name: String,
    },
    /// Changes a column's type, casting what's in it. A value that can't be
    /// cast fails the request.
    SetColumnType {
        schema_name: String,
        table_name: String,
        column_name: String,
        data_type: String,
    },
    SetColumnNotNull {
        schema_name: String,
        table_name: String,
        column_name: String,
        not_null: bool,
    },
    /// Sets a column's default to a SQL expression, or with `None` takes it
    /// away.
    SetColumnDefault {
        schema_name: String,
        table_name: String,
        column_name: String,
        default: Option<String>,
    },
    /// Declares that a column links to a table, or with `None` that it links
    /// nowhere. Its type has to be that of the table's primary key already.
    SetColumnLink {
        schema_name: String,
        table_name: String,
        column_name: String,
        link: Option<LinkTarget>,
    },
    AddConstraint {
        schema_name: String,
        table_name: String,
        kind: ConstraintKind,
        columns: Vec<String>,
    },
    /// Drops the constraint of this `kind` over exactly these `columns`.
    DropConstraint {
        schema_name: String,
        table_name: String,
        kind: ConstraintKind,
        columns: Vec<String>,
    },
    /// Renames a row of `metadata.computed_column`, and its field's row of
    /// `metadata.field` with it.
    RenameComputedColumn {
        schema_name: String,
        table_name: String,
        name: String,
        new_name: String,
    },
    /// Deletes a row of `metadata.computed_column`, and its field's row of
    /// `metadata.field` with it.
    DropComputedColumn {
        schema_name: String,
        table_name: String,
        name: String,
    },
    /// Renames a row of `metadata.custom_comparison`.
    RenameCustomComparison {
        schema_name: String,
        table_name: String,
        name: String,
        new_name: String,
    },
    /// Deletes a row of `metadata.custom_comparison`.
    DropCustomComparison {
        schema_name: String,
        table_name: String,
        name: String,
    },
}

/// One write to a stored piece of Querydown, or a record deleted, that a `ddl`
/// request carries along with its operations: the frontend's rewrite of what
/// names a table, column, computed column or custom comparison the request
/// renames or drops, or a record the user chose to delete because the change
/// breaks it.
///
/// Each names its record as it is *before* the request's operations, which
/// then carry it along as they carry any record. Each has to find exactly one
/// record, or the whole request fails.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DdlRewrite {
    /// A saved query's stored definition (JSON). `id` is its source's, as
    /// `source.update_definition` takes it. Bumps the source's `modified_at`.
    QueryDefinition {
        id: String,
        definition: String,
    },
    /// A playlist's stored definition (JSON). `id` is its source's, as
    /// `source.update_definition` takes it. Bumps the source's `modified_at`.
    PlaylistDefinition {
        id: String,
        definition: String,
    },
    /// A preset's Querydown. Bumps its `modified_at`.
    PresetDefinition {
        id: String,
        definition: String,
    },
    /// The expression of a row of `metadata.computed_column`. `None` takes a
    /// built-in's override back to the app's own.
    ComputedColumnExpression {
        schema_name: String,
        table_name: String,
        name: String,
        expression: Option<String>,
    },
    /// The condition of a row of `metadata.custom_comparison`.
    CustomComparisonExpression {
        schema_name: String,
        table_name: String,
        name: String,
        expression: Option<String>,
    },
    /// One of a table's Querydown settings, on its row of `metadata.table`.
    /// `None` goes back to the app's default.
    TableQuerydown {
        schema_name: String,
        table_name: String,
        setting: TableQuerydownSetting,
        text: Option<String>,
    },
    /// A related-record field's customized sort and display, on its row of
    /// `metadata.field`. Both are written; `None` goes back to the default.
    FieldQuerydown {
        schema_name: String,
        table_name: String,
        field: FieldRef,
        sorting: Option<String>,
        display: Option<String>,
    },
    /// A contextual query's stored definition (JSON): the `query` column of
    /// `metadata.contextual_query`. `None` takes an override of one of the
    /// app's built-in queries back to the app's own.
    ContextualQuery {
        id: String,
        definition: Option<String>,
    },
    /// The user's Querydown prelude: the `querydown_prelude` setting. An empty
    /// `text` is the default, so it deletes the setting's row, as the frontend
    /// does when the prelude is cleared.
    Prelude {
        text: String,
    },
    /// Deletes a saved query and its source, as `query.delete` does. `id` is
    /// the source's.
    DeleteQuery {
        id: String,
    },
    DeletePreset {
        id: String,
    },
    /// Deletes a contextual query, and its field's rows of `metadata.field`.
    DeleteContextualQuery {
        id: String,
    },
}

/// Params for `ddl`: the changes to make, in order, as one transaction. If any
/// is refused or fails, none of them is made.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DdlParams {
    /// Writes to the app's stored Querydown and deletions of records, made
    /// first, in order, in the same transaction as the operations.
    #[serde(default)]
    #[ts(as = "Option<Vec<DdlRewrite>>", optional)]
    pub rewrites: Vec<DdlRewrite>,
    pub operations: Vec<DdlOperation>,
}

/// Params of `collection.leftover_folders`: the `file` records a deletion would
/// take, by id.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CollectionLeftoverFoldersParams {
    pub file_ids: Vec<String>,
}

/// A folder of the collection that deleting some audio files would leave with
/// no audio anywhere in it, though not empty: cover art, a cue sheet, a rip
/// log. It's the outermost such folder (an artist's, if the album was the
/// artist's only one), and never the collection's own. A `dml` request can
/// delete it along with the audio (`deleteFolders`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LeftoverFolder {
    /// The folder as `file.path` names a file: `./Artist/Album`.
    pub path: String,
    /// The files left in it, relative to it (`Scans/back.jpg`), in order: the
    /// first few of them, for a glimpse of what they are.
    pub files: Vec<String>,
    /// How many files are left in it in all.
    pub file_count: u32,
}

/// Params of `album.find_cover`: one album, and where to look for its cover.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AlbumFindCoverParams {
    pub album_id: String,
    /// Look at the pictures in the album's folder.
    pub folder: bool,
    /// Look at the pictures embedded in its tracks' tags.
    pub track_metadata: bool,
}

/// Where `album.find_cover` found a cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CoverSource {
    Folder,
    TrackMetadata,
}

/// What `album.find_cover` found. When it found a cover, the album holds it now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FoundCover {
    /// The cover's attachment, or `null` when none was found, and the album's
    /// cover was left as it was.
    pub cover: Option<AttachmentRow>,
    pub source: Option<CoverSource>,
    /// Whether the album already held this cover.
    pub unchanged: bool,
}

/// One record of `app.attachment`, as an upload (`POST /api/attachments`)
/// answers it: content the user uploaded into an attachment field, stored once
/// under its hash. See `specs/2026-11-attachment-fields/spec.md`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRow {
    /// The content's BLAKE3 hash, in lowercase hex: 64 characters. An
    /// attachment field holds this.
    pub id: String,
    /// A bare `type/subtype`, lowercased: what the content's first bytes say
    /// it is, else what the browser said, else `application/octet-stream`.
    pub mime: String,
    /// The content's size in bytes.
    #[ts(type = "number")]
    pub size: i64,
    /// An image's width in pixels; `null` for anything else.
    pub width: Option<i32>,
    /// An image's height in pixels; `null` for anything else.
    pub height: Option<i32>,
    /// When this content first arrived: UTC civil time, `YYYY-MM-DD HH:MM:SS`.
    pub added: String,
}

/// One kind of live data: a list every device follows as it changes, rather
/// than loading once and waiting for Refresh. A write that changes one of
/// these announces it on the change stream (`GET /api/events`), and a device
/// in the foreground refetches that topic's list. The stream says only *which*
/// topic changed, never what to.
///
/// See `specs/2026-11-live-updates/spec.md` for which writes announce which
/// topic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum Topic {
    /// Saved queries and playlists, and the explorer's folders.
    Sources,
    Presets,
    /// The `settings.settings` key/value store (the Querydown prelude).
    Settings,
    Keybindings,
    FieldMetadata,
    TableSettings,
    ComputedColumns,
    CustomComparisons,
    ContextualQueries,
    /// The `rating` table, which the app treats as a fixed vocabulary.
    Ratings,
    /// The database's catalog: its tables, their columns and constraints, and
    /// the relationships declared between them. `ddl` changes it, and so does
    /// an outside writer.
    Schema,
}

impl Topic {
    /// Every topic, in declaration order.
    pub const ALL: &[Topic] = &[
        Topic::Sources,
        Topic::Presets,
        Topic::Settings,
        Topic::Keybindings,
        Topic::FieldMetadata,
        Topic::TableSettings,
        Topic::ComputedColumns,
        Topic::CustomComparisons,
        Topic::ContextualQueries,
        Topic::Ratings,
        Topic::Schema,
    ];
}

/// The request header a client names itself with on every RPC call, so a
/// [`TopicChanged`] it caused can be told apart from another device's.
pub const CLIENT_ID_HEADER: &str = "x-radiocrate-client";

/// The first message on every change-stream connection (SSE event `hello`):
/// which server run this is, and how far each topic's version has got.
///
/// `epoch` is chosen at random when the server starts, and versions start over
/// at 0 with it, so a client that sees a new epoch refetches everything rather
/// than comparing numbers from another run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EventsHello {
    pub epoch: String,
    #[ts(type = "Record<Topic, number>")]
    pub versions: std::collections::BTreeMap<Topic, u64>,
}

/// A change-stream message (SSE event `changed`): a write changed `topic`,
/// whose version is now `version`. `origin` is the [`CLIENT_ID_HEADER`] of the
/// client that wrote it, or `None` for the server's own writes and for writers
/// outside the app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TopicChanged {
    pub topic: Topic,
    #[ts(type = "number")]
    pub version: u64,
    pub origin: Option<String>,
}

/// One method in the RPC surface, as consumed by the client generator.
///
/// The registry ([`METHODS`]) is the one hand-maintained list here; it names each
/// method, the generated client function, and the TS types on either side. The
/// TS type *definitions* still come from the `ts-rs` derives above (or, for DML,
/// the generator's static block), so this only wires names together.
pub struct Method {
    /// The JSON-RPC method name, e.g. `"source.list"`.
    pub wire: &'static str,
    /// The generated client function name, e.g. `"sourceList"`.
    pub func: &'static str,
    /// The TS type of the single params argument, or `None` for a no-arg method.
    pub params: Option<&'static str>,
    /// The TS type the method resolves to, e.g. `"Source[]"` or `"null"`.
    pub result: &'static str,
}

/// Every `POST /api/rpc` method, in a stable order. Mirrors the dispatch in
/// `backend::rpc` and `backend::dml`.
pub const METHODS: &[Method] = &[
    Method {
        wire: "source.list",
        func: "sourceList",
        params: None,
        result: "Source[]",
    },
    Method {
        wire: "source.record_play",
        func: "sourceRecordPlay",
        params: Some("SourceRecordPlayParams"),
        result: "null",
    },
    Method {
        wire: "source.rename",
        func: "sourceRename",
        params: Some("SourceRenameParams"),
        result: "null",
    },
    Method {
        wire: "source.update_definition",
        func: "sourceUpdateDefinition",
        params: Some("SourceUpdateDefinitionParams"),
        result: "null",
    },
    Method {
        wire: "source.arrange",
        func: "sourceArrange",
        params: Some("SourceArrangeParams"),
        result: "null",
    },
    Method {
        wire: "query.add",
        func: "queryAdd",
        params: Some("Source"),
        result: "null",
    },
    Method {
        wire: "query.delete",
        func: "queryDelete",
        params: Some("QueryDeleteParams"),
        result: "null",
    },
    Method {
        wire: "folder.list",
        func: "folderList",
        params: None,
        result: "SourceFolder[]",
    },
    Method {
        wire: "folder.add",
        func: "folderAdd",
        params: Some("SourceFolder"),
        result: "null",
    },
    Method {
        wire: "folder.rename",
        func: "folderRename",
        params: Some("FolderRenameParams"),
        result: "null",
    },
    Method {
        wire: "folder.delete",
        func: "folderDelete",
        params: Some("FolderDeleteParams"),
        result: "null",
    },
    Method {
        wire: "preset.list",
        func: "presetList",
        params: None,
        result: "Preset[]",
    },
    Method {
        wire: "preset.add",
        func: "presetAdd",
        params: Some("Preset"),
        result: "null",
    },
    Method {
        wire: "preset.update",
        func: "presetUpdate",
        params: Some("PresetUpdateParams"),
        result: "null",
    },
    Method {
        wire: "preset.delete",
        func: "presetDelete",
        params: Some("PresetDeleteParams"),
        result: "null",
    },
    Method {
        wire: "preset.built_in_default.list",
        func: "presetBuiltInDefaultList",
        params: None,
        result: "BuiltInPresetDefault[]",
    },
    Method {
        wire: "preset.built_in_default.set",
        func: "presetBuiltInDefaultSet",
        params: Some("PresetBuiltInDefaultSetParams"),
        result: "null",
    },
    Method {
        wire: "keybinding.list",
        func: "keybindingList",
        params: None,
        result: "Keybinding[]",
    },
    Method {
        wire: "keybinding.set",
        func: "keybindingSet",
        params: Some("Keybinding"),
        result: "null",
    },
    Method {
        wire: "keybinding.delete",
        func: "keybindingDelete",
        params: Some("KeybindingDeleteParams"),
        result: "null",
    },
    Method {
        wire: "setting.list",
        func: "settingList",
        params: None,
        result: "Setting[]",
    },
    Method {
        wire: "setting.set",
        func: "settingSet",
        params: Some("Setting"),
        result: "null",
    },
    Method {
        wire: "setting.delete",
        func: "settingDelete",
        params: Some("SettingDeleteParams"),
        result: "null",
    },
    Method {
        wire: "metadata.field.list",
        func: "metadataFieldList",
        params: None,
        result: "FieldMetadataRow[]",
    },
    Method {
        wire: "metadata.field.set_visible",
        func: "metadataFieldSetVisible",
        params: Some("MetadataFieldSetVisibleParams"),
        result: "null",
    },
    Method {
        wire: "metadata.field.set_order",
        func: "metadataFieldSetOrder",
        params: Some("MetadataFieldSetOrderParams"),
        result: "null",
    },
    Method {
        wire: "metadata.field.reset_order",
        func: "metadataFieldResetOrder",
        params: Some("MetadataFieldResetOrderParams"),
        result: "null",
    },
    Method {
        wire: "metadata.field.set_display",
        func: "metadataFieldSetDisplay",
        params: Some("MetadataFieldSetDisplayParams"),
        result: "null",
    },
    Method {
        wire: "metadata.field.set_sorting",
        func: "metadataFieldSetSorting",
        params: Some("MetadataFieldSetSortingParams"),
        result: "null",
    },
    Method {
        wire: "metadata.table.list",
        func: "metadataTableList",
        params: None,
        result: "TableMetadataRow[]",
    },
    Method {
        wire: "metadata.table.set_visible",
        func: "metadataTableSetVisible",
        params: Some("MetadataTableSetVisibleParams"),
        result: "null",
    },
    Method {
        wire: "metadata.table.set_order",
        func: "metadataTableSetOrder",
        params: Some("MetadataTableSetOrderParams"),
        result: "null",
    },
    Method {
        wire: "metadata.table.reset_order",
        func: "metadataTableResetOrder",
        params: None,
        result: "null",
    },
    Method {
        wire: "metadata.table.set_querydown",
        func: "metadataTableSetQuerydown",
        params: Some("MetadataTableSetQuerydownParams"),
        result: "null",
    },
    Method {
        wire: "metadata.computed_column.list",
        func: "metadataComputedColumnList",
        params: None,
        result: "ComputedColumnRow[]",
    },
    Method {
        wire: "metadata.computed_column.set",
        func: "metadataComputedColumnSet",
        params: Some("ComputedColumnRow"),
        result: "null",
    },
    Method {
        wire: "metadata.computed_column.rename",
        func: "metadataComputedColumnRename",
        params: Some("MetadataComputedColumnRenameParams"),
        result: "null",
    },
    Method {
        wire: "metadata.computed_column.delete",
        func: "metadataComputedColumnDelete",
        params: Some("MetadataComputedColumnDeleteParams"),
        result: "null",
    },
    Method {
        wire: "metadata.custom_comparison.list",
        func: "metadataCustomComparisonList",
        params: None,
        result: "CustomComparisonRow[]",
    },
    Method {
        wire: "metadata.custom_comparison.set",
        func: "metadataCustomComparisonSet",
        params: Some("CustomComparisonRow"),
        result: "null",
    },
    Method {
        wire: "metadata.custom_comparison.rename",
        func: "metadataCustomComparisonRename",
        params: Some("MetadataCustomComparisonRenameParams"),
        result: "null",
    },
    Method {
        wire: "metadata.custom_comparison.delete",
        func: "metadataCustomComparisonDelete",
        params: Some("MetadataCustomComparisonDeleteParams"),
        result: "null",
    },
    Method {
        wire: "table.summarize",
        func: "tableSummarize",
        params: None,
        result: "TableSummary[]",
    },
    Method {
        wire: "collection.rescan",
        func: "collectionRescan",
        params: None,
        result: "null",
    },
    Method {
        wire: "collection.scan",
        func: "collectionScan",
        params: None,
        result: "null",
    },
    Method {
        wire: "collection.scan_progress",
        func: "collectionScanProgress",
        params: None,
        result: "ScanProgress",
    },
    Method {
        wire: "collection.leftover_folders",
        func: "collectionLeftoverFolders",
        params: Some("CollectionLeftoverFoldersParams"),
        result: "LeftoverFolder[]",
    },
    Method {
        wire: "album.find_cover",
        func: "albumFindCover",
        params: Some("AlbumFindCoverParams"),
        result: "FoundCover",
    },
    Method {
        wire: "dml",
        func: "dml",
        params: Some("DmlRequest"),
        result: "DmlResult",
    },
    Method {
        wire: "ddl",
        func: "ddl",
        params: Some("DdlParams"),
        result: "null",
    },
    Method {
        wire: "app.version",
        func: "appVersion",
        params: None,
        result: "AppVersion",
    },
    Method {
        wire: "app.collection",
        func: "appCollection",
        params: None,
        result: "AppCollection",
    },
];

/// The `export type … = …;` declaration for every `ts-rs`-modeled wire type, in
/// the order the generated `types.ts` should list them. The DML types are *not*
/// here — the generator prepends them as a static block (see the module docs).
#[must_use]
pub fn type_decls() -> Vec<String> {
    // `TS::decl()` yields `type Name = { … };` with camelCased fields; we only add
    // the `export` keyword. Cross-type references (e.g. inside arrays) resolve by
    // name within the single generated file. The default `Config` is all we need —
    // per-field `#[ts(type = "number")]` overrides already pin the i64 timestamps,
    // so its `large_int` setting never applies to our types.
    let cfg = Config::default();
    vec![
        format!("export {}", SourceKind::decl(&cfg)),
        format!("export {}", Source::decl(&cfg)),
        format!("export {}", SourceFolder::decl(&cfg)),
        format!("export {}", TreeItemKind::decl(&cfg)),
        format!("export {}", Placement::decl(&cfg)),
        format!("export {}", FilterStrategy::decl(&cfg)),
        format!("export {}", Preset::decl(&cfg)),
        format!("export {}", Keybinding::decl(&cfg)),
        format!("export {}", Setting::decl(&cfg)),
        format!("export {}", AppVersion::decl(&cfg)),
        format!("export {}", AppCollection::decl(&cfg)),
        format!("export {}", ScanPhase::decl(&cfg)),
        format!("export {}", ScanState::decl(&cfg)),
        format!("export {}", ScanProgress::decl(&cfg)),
        format!("export {}", QueryDeleteParams::decl(&cfg)),
        format!("export {}", SourceRecordPlayParams::decl(&cfg)),
        format!("export {}", SourceRenameParams::decl(&cfg)),
        format!("export {}", SourceUpdateDefinitionParams::decl(&cfg)),
        format!("export {}", SourceArrangeParams::decl(&cfg)),
        format!("export {}", FolderRenameParams::decl(&cfg)),
        format!("export {}", FolderDeleteParams::decl(&cfg)),
        format!("export {}", PresetUpdateParams::decl(&cfg)),
        format!("export {}", PresetDeleteParams::decl(&cfg)),
        format!("export {}", BuiltInPresetDefault::decl(&cfg)),
        format!("export {}", PresetBuiltInDefaultSetParams::decl(&cfg)),
        format!("export {}", KeybindingDeleteParams::decl(&cfg)),
        format!("export {}", SettingDeleteParams::decl(&cfg)),
        format!("export {}", FieldRef::decl(&cfg)),
        format!("export {}", MultiLink::decl(&cfg)),
        format!("export {}", FieldMetadataRow::decl(&cfg)),
        format!("export {}", MetadataFieldSetVisibleParams::decl(&cfg)),
        format!("export {}", FieldOrder::decl(&cfg)),
        format!("export {}", MetadataFieldSetOrderParams::decl(&cfg)),
        format!("export {}", MetadataFieldResetOrderParams::decl(&cfg)),
        format!("export {}", MetadataFieldSetDisplayParams::decl(&cfg)),
        format!("export {}", MetadataFieldSetSortingParams::decl(&cfg)),
        format!("export {}", TableMetadataRow::decl(&cfg)),
        format!("export {}", MetadataTableSetVisibleParams::decl(&cfg)),
        format!("export {}", TableOrder::decl(&cfg)),
        format!("export {}", MetadataTableSetOrderParams::decl(&cfg)),
        format!("export {}", TableQuerydownSetting::decl(&cfg)),
        format!("export {}", MetadataTableSetQuerydownParams::decl(&cfg)),
        format!("export {}", ComputedColumnRow::decl(&cfg)),
        format!("export {}", MetadataComputedColumnRenameParams::decl(&cfg)),
        format!("export {}", MetadataComputedColumnDeleteParams::decl(&cfg)),
        format!("export {}", CustomComparisonRow::decl(&cfg)),
        format!(
            "export {}",
            MetadataCustomComparisonRenameParams::decl(&cfg)
        ),
        format!(
            "export {}",
            MetadataCustomComparisonDeleteParams::decl(&cfg)
        ),
        format!("export {}", ColumnSummary::decl(&cfg)),
        format!("export {}", TableSummary::decl(&cfg)),
        format!("export {}", LinkTarget::decl(&cfg)),
        format!("export {}", ConstraintKind::decl(&cfg)),
        format!("export {}", DdlOperation::decl(&cfg)),
        format!("export {}", DdlRewrite::decl(&cfg)),
        format!("export {}", DdlParams::decl(&cfg)),
        format!("export {}", CollectionLeftoverFoldersParams::decl(&cfg)),
        format!("export {}", LeftoverFolder::decl(&cfg)),
        format!("export {}", AttachmentRow::decl(&cfg)),
        format!("export {}", AlbumFindCoverParams::decl(&cfg)),
        format!("export {}", CoverSource::decl(&cfg)),
        format!("export {}", FoundCover::decl(&cfg)),
        format!("export {}", Topic::decl(&cfg)),
        format!("export {}", EventsHello::decl(&cfg)),
        format!("export {}", TopicChanged::decl(&cfg)),
    ]
}
