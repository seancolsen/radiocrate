# De-duplicating albums at scan time

**Status:** proposed · **Drafted:** 2026-12-02

The scanner makes an album for each group of new files that share an album tag
and a folder (`collect_albums`, `backend/src/scanner/prepare.rs`). The key is
`(album tag, album folder)`, compared byte for byte. It only groups this
scan's new files, so a new file never joins an album the library already
has. Some albums end up split in two:

- **A file added to an album's folder later** gets an album of its own with
  the same title. This happens with a track that finished downloading late, a
  bonus track, a second disc, or a re-ripped file that replaces a broken one.
  It's the commonest case, and the least ambiguous one.
- **Tracks of one folder whose album tags differ slightly** (`Rumours` and
  `Rumours `, `Abbey Road` and `abbey road`, `OK Computer` and `OK Computer
  (Disc 1)`) make one album per spelling.
- **An album split over sibling folders** (`Artist - Album CD1/`,
  `Artist - Album CD2/`) makes one album per folder. Disc folders *inside*
  the album's folder (`Album/CD1/`) are already looked through
  (`album_directory`).

This spec proposes that the scanner decide, for each group of new files,
whether it's an album the library (or this scan) already has. If it is, the
files join that album instead of making a new one. It doesn't clean up
duplicates already in a library (§8).

## 1. Principles

1. **A false merge is worse than a missed one.** A missed merge shows up as
   two albums with the same title next to each other in Albums. The user fixes
   it by bulk-editing the stray tracks' `album`. A false merge hides one
   album's tracks inside another, and to undo it the user first has to work out
   which tracks came from where. So every rule below requires positive evidence
   and gives way to any contradiction. When the evidence is ambiguous, the
   scanner makes a new album, as it does today.
2. **Same release, never same work.** Merging puts back together one release
   that was split apart. It never combines different releases of the same
   music: a remaster, a deluxe edition, a live album, or a second copy in
   another format. Edition qualifiers like `(Deluxe Edition)` or
   `(2011 Remaster)` stay part of the title.
3. **Tags are still read once** (AGENTS.md, "The scanner reads tags once").
   Only the new files' tags are read. An existing album is matched by what the
   library holds now: its title, year, its tracks' folders, credits and
   positions. A known file's tags are never read again, even to learn what its
   album was tagged.
4. **Existing records are never changed.** When new files join an existing
   album, the album's title, year and cover stay as they are, even where they
   are empty. The only write is the new tracks' `album`.
5. **No schema change** for what's proposed here (§9 discusses one).

## 2. The title key

Two titles are the same if their **title keys** are equal. A title key is the
title:

1. with its trailing **disc designator** removed (§2.1),
2. lowercased (`str::to_lowercase`),
3. with the typographic variants a tagger introduces folded to one form:
   `’ ‘ ʼ` → `'`, `“ ”` → `"`, `‐ ‑ – —` → `-`, `…` → `...`, and a
   no-break space → a space,
4. with leading and trailing whitespace trimmed, and runs of whitespace
   collapsed to one space.

There's no Unicode normalization (NFC/NFKC), which would need a new dependency
(`unicode-normalization` isn't in `Cargo.lock`). There's no stemming and no
edit distance. Each step removes a difference that no person would read as a
different title. Fuzzy matching would merge `Live` with `Life`, or `Vol. 1` with
`Vol. 2`.

**An empty title key never matches anything outside its own folder.** Tracks
with no album tag are each folder's "no album", as they are today. They aren't
one album collection-wide.

### 2.1 Disc designators

A title ending in a disc designator is one disc of a multi-disc album:
`Album (Disc 1)`, `Album [CD 2]`, `Album - Disc 2`, `Album, disc 1 of 2`,
`Album CD2`. The pattern is case-insensitive and anchored at the end:

```text
[\s,:\-–—]*[(\[]?\s*(disc|disk|cd)\s*(\d{1,2})(\s*(of|/)\s*\d{1,2})?\s*[)\]]?$
```

When a new file's album tag matches the pattern:

- **the album's title is stored without the designator.** This applies even
  when the album doesn't merge with anything, so a second disc that arrives in
  a later scan finds `Album` and not `Album (Disc 1)`.
- **the track's `disc_number` comes from the designator** when its tags have
  none. A disc tag on the file takes precedence.

The same pattern also applies to the **name of the album's folder**
(`Artist - Album CD2/`), but only to fill an untagged `disc_number`. A folder
name is never a title. A disc folder inside the album's folder (`Album/CD2/`,
which `is_disc_folder` already recognizes) also fills an untagged
`disc_number`. Without these disc numbers, §3.2's position check would see two
discs that each have a track 1 as a collision.

A title that is only a designator (`CD1`) is left alone. Its key would be
empty.

## 3. When two albums are the same

The scanner compares **units**. A unit is either an album the library already
has, or a group of this scan's new files that share a folder and a title key
(§4). Two units are the same album when **nothing contradicts it (§3.2)** and
**one positive rule holds (§3.1)**.

### 3.1 Positive evidence (one is required)

| Rule | Holds when |
| --- | --- |
| **Same folder** | The two units share an album folder (the folder `album_directory` gives, through disc folders) and have the same title key. The collection's root isn't a folder for this rule (`is_album_folder`), since loose files in the root share no album. |
| **Same release** | Both units carry the same MusicBrainz album id (`MUSICBRAINZ_ALBUMID`). An existing album has no stored id (§9), so in practice this only compares groups within one scan. |
| **Same title and artist** | The title keys are equal and not empty, and the artists agree. The artists agree when the album-artist tags are equal (compared like titles, steps 2–4 of §2), or, if either unit has no album-artist tag, when their main artists (§3.3) share a name. |

### 3.2 Contradictions (any one rules a match out)

| Contradiction | Applies to |
| --- | --- |
| **Different MusicBrainz album ids**, both present | Any pair. Two releases with the same title (an original and its remaster) stay apart. |
| **Different album-artist tags**, both present | Any pair, *including the same folder*. Two `Greatest Hits` downloaded into one `Downloads/` folder stay apart. Today they're one album. |
| **Different years**, both present | Pairs that aren't in the same folder. Weezer's three albums titled `Weezer` (1994, 2001, 2008) stay apart. Within one folder, tracks often carry both an original and a reissue year, as they do today, so the year isn't checked there. |
| **A position collision** | Any pair. Both units have a track whose file is on disk at the same `(disc_number, track_number)`. A missing disc number counts as disc 1. A track with no track number never collides. This catches two copies of one album (`Album [FLAC]/` and `Album [MP3]/`), and a disc 2 with no disc tags whose folder had no designator either. |

A track whose **file is missing** from disk doesn't occupy its position. So a
re-ripped `05. Song.flac` that replaces a deleted `05. Song.mp3` joins the
album. The old track stays, without its file, because the scanner never
deletes a record. Duplicate *tracks* are out of scope (§8).

### 3.3 Main artists

A unit's main artists are the artists credited on the most of its tracks
(ties included). The album's built-in `main_artists` computed column defines
them the same way (`#credit.artist.name%top(\\%count \d)`,
`query/computedColumns.ts`). The scanner computes its own copy in Rust for
new groups and in SQL for existing albums. It doesn't read the user's override
of the computed column, which is Querydown the backend doesn't compile. Names
are compared like titles (steps 2–4 of §2).

A compilation with no album-artist tags has a different top artist in each
folder. So a compilation split over two folders doesn't merge. That is the
conservative outcome. Inside one folder, a compilation merges through the
same-folder rule.

## 4. The procedure

This runs after classifying (`classify_all`, `resolve_conflicts`) and only
when the scan found new files. A re-scan with nothing new does no extra work.

1. **Group the new files** by album folder and title key. This replaces
   today's `(raw tag, folder)` grouping, so differently spelled tags in one
   folder are already one group. Files in the collection's root are grouped
   by title key with root as their folder, as today. Only §3's
   title-and-artist rule merges them with anything else.
2. **Load the candidate existing albums.** First, one query reads every
   album's `id` and `title`, and the title keys are computed in Rust. Then, for
   the albums whose key equals some new group's key (or whose folder some
   group shares), a second query reads:
   - `year`;
   - each track's file path (after this scan's moves are applied), its file
     id, `disc_number` and `track_number`;
   - the per-artist credit counts, for §3.3.

   A file is on disk if this scan saw it: skipped, modified, or moved to.
3. **Build clusters, in a fixed order.** The existing candidates come first,
   ordered by id. Then the new groups, ordered by folder path and then title
   key. Each new group is compared with every cluster so far, and each
   comparison is against the whole cluster, using the positions, years and
   artists the cluster has gathered. That way A ~ B and B ~ C can't merge A
   with C when A and C collide.
   - If exactly one cluster matches, the group joins it.
   - If several match, a cluster it shares a folder with wins. If that still
     leaves more than one (say the library already has two `Rumours`), the
     group joins none and starts its own. That case is logged (§6).
   - If none match, the group starts a new cluster.

   Existing albums are never compared with each other. Merging those is §8's.
4. **Write.** A cluster with an existing album gives that album's id to every
   new track in it, and no `album` row is staged for it. A cluster of new
   groups only stages one album:
   - **title:** the most common raw title among its tracks, without its disc
     designator. A tie goes to the first track by path.
   - **year:** the most common non-null year.
   - **folder** (for the cover search): the first album folder by path. The
     cover search is given **tracks** from all the cluster's folders.

The output of `prepare` keeps its shape. `StagingTrack.album` is either a new
album's id or an existing one's. `BATCH_SQL` doesn't change, because
`INSERT INTO track (…, album, …)` doesn't care whether the album was inserted
in the same batch. `album_covers::find_covers` still only sees new albums, so a
new disc joining an existing album never brings a cover with it (principle 4).

## 5. Examples

| On disk (new files unless noted) | Today | Proposed |
| --- | --- | --- |
| `Rumours/12. Bonus.flac` (tag `Rumours`), where `Rumours/` is an existing album | A second `Rumours` | Joins it (same folder) |
| Two tracks of one folder tagged `OK Computer` and `ok computer ` | Two albums | One (same folder) |
| `Album CD1/` and `Album CD2/`, tag `Album`, same artist and year, no disc tags | Two albums | One, disc numbers 1 and 2 from the folder names |
| `Album/` with tags `Album (Disc 1)` and `Album (Disc 2)` | Two albums | One `Album`, discs 1 and 2 |
| `Album (Disc 2)/` added a month after disc 1, which is stored as `Album` | A second album | Joins it (same title and artist, no collision) |
| `Album [FLAC]/` and `Album [MP3]/`, same tags | Two albums | Two (positions collide) |
| `Weezer/` (1994) and `Weezer (Green)/` (2001), both tagged `Weezer` | Two albums | Two (years differ) |
| Two `Greatest Hits` by different artists in `Downloads/` | One album | Two if their album-artist tags differ; one, as today, if they have none |
| `Rumours (Live)/`, tag `Rumours (Live)` (`rescan.spec.ts`) | A new album | A new album (different title key) |
| `05. Song.flac` replacing a deleted `05. Song.mp3` in an existing album | A new album | Joins the album; the old track stays without its file |
| An existing album the user renamed from `Album` to `Album (Remaster)`; a new track tagged `Album` in its folder | A new album | A new album (title keys differ; see §9) |

## 6. What the user sees

A merge is silent in the UI, as everything else a scan does is. The
`collection.rescan` RPC returns `null`, and a re-scan announces no change
(`specs/2026-11-live-updates/spec.md` §3.1). The scanner logs each decision,
using the existing "constant message, variable fields" style (DEVELOPMENT.md,
"Logging"):

```rust
info!(album = %title, rule = "same folder", tracks = n, "new files joined an existing album");
info!(album = %title, rule = "same title and artist", folders = n, "merged new albums");
info!(album = %title, candidates = n, "album match ambiguous; made a new album");
debug!(album = %title, reason = "years differ", "kept apart from a same-titled album");
```

`scan complete` gains a `joined` count and a `merged` count. A scan summary in
the UI ("3 tracks joined existing albums") is possible, but this spec doesn't
propose one.

## 7. Implementation

| Step | Where | Ends in |
| --- | --- | --- |
| 1. Title key, disc designators, disc from folder | New `scanner/identity.rs`, pure functions | Unit tests: a table of titles and their keys, designators and false positives (`Live on Disc` stays) |
| 2. Read album artist and MusicBrainz album id | `metadata.rs`: `StandardTagKey::AlbumArtist` and `MusicBrainzAlbumId` (both in symphonia-core 0.5.5) into `TrackMetadata` as `album_artist: Option<String>` and `release_id: Option<String>`. Not stored. | `cargo test -p backend` |
| 3. Grouping by folder and title key, and disc fill-in | `prepare.rs` `collect_albums` | Unit tests over `ScanResults` made in memory |
| 4. Loading candidates | `staging.rs` `load_album_candidates(conn, keys, folders)` | A db test over a migrated library |
| 5. Clustering | `identity.rs`: `cluster(existing, groups) -> Vec<Cluster>` | Unit tests, one per row of §5, plus one for the order (A ~ B, B ~ C, A collides with C) |
| 6. Wiring | `scan.rs` and `prepare.rs`: `prepare_staging_data` takes the clusters | `scan.rs` tests on real files (below) |
| 7. E2E | `frontend/tests/e2e/rescan.spec.ts` | One journey (below) |

**Scan tests** (`scan.rs`, like `new_albums_get_covers_from_their_folders_or_their_tracks`)
copy the cover fixture files and retag them with lofty, which is already a
dependency. They scan, add files, re-scan, and read `album` and `track`:

- a file added to a known album's folder joins it, and the album's title,
  year and cover are untouched;
- `Album CD1/` and `Album CD2/` with untagged discs make one album, with discs
  1 and 2;
- two copies of one album stay two;
- a scan with no new files runs no candidate query (assert on the log, or on a
  counter the test can read).

**E2E**, one journey in `rescan.spec.ts`, arranged like "a file added to the
collection shows up in Tracks": copy a Rumours track into `Fleetwood Mac -
Rumours/` as track 12 with a new title, its album tag in lowercase, and
re-scan. Albums still says **6 albums**, and the Rumours row's track count
is 12. The existing journey's `Rumours (Live)` still makes a 7th album, so it
stays as it is and now covers the "different title" half.

Docs: update `scanner/mod.rs`'s module docs and DEVELOPMENT.md (a short
"Albums at scan time" section next to "Album covers"). AGENTS.md's
"The scanner reads tags once" doesn't change. The rule it describes is
principle 3.

## 8. Not in this spec

- **Duplicate albums already in a library.** This spec stops new ones. For
  existing ones, the user needs a **Merge albums** record action (one entry
  in `record/actions.ts`, multi-record): it moves the other albums' tracks to
  the first and deletes the rest, through the existing deletion planner for
  anything that references them. The same `identity.rs` rules could back a
  "Possible duplicate albums" query or check. That is a separate spec.
- **Duplicate tracks** (two copies of a file, or a replaced file whose old
  track remains). The scanner never deletes a record, and that stays true.
- **Ignored albums.** A new album that matches an `ignored_album` (title key
  plus artist, §3) could be flagged at scan time ("you ignored this album").
  It would use the same identity function, but it's a separate feature.
- **Editions as related albums** (a remaster linked to its original). Albums
  stay apart, and nothing links them.
- **A setting to turn merging off.** The rules are meant to be conservative
  enough not to need one. If that turns out to be wrong, a `--no-album-merge`
  flag for `scan` and `serve` would be the smallest escape hatch.

## 9. Open questions

1. **Should an album remember its scan identity?** Existing albums are matched
   by their *current* title. If the user retitles one, a later file for it
   (tagged with the old title) doesn't find it (last row of §5). If the
   album-artist tag and MusicBrainz release id were stored, the same-release
   and artist rules would work against existing albums too, instead of falling
   back to main artists. Storing them means a migration that adds columns to
   `album` (`album_artist`, `musicbrainz_album_id`), an update to
   `LOCKED_TABLES` and `cargo xtask gen-api`, and a place in the album's
   built-in field order. The id would also let "Find cover art" ask the Cover
   Art Archive for the exact release. Recommendation: do this as a follow-up
   once the rules here have run against a real collection, so the evidence
   shows whether title drift happens often enough to matter.
2. **Root-level loose files.** Today they group by tag alone, artist or not.
   Under this spec they still do (the root is grouped by title key, step 1),
   and only the album-artist contradiction splits them. Should root files
   group by title *and* main artist instead? This is rare in practice, since
   most collections keep albums in folders. The proposal keeps today's
   behavior apart from the album-artist check.
3. **The folder-name disc designator** only fills a missing `disc_number`. It
   never affects grouping on its own. `Album CD1/` and `Album CD2/` still need
   the same-title-and-artist rule to merge. Is that too strict for a
   collection without album-artist tags whose discs have different top
   artists? If so, a "sibling folders that differ only in their designator"
   rule could count as same-folder evidence.
