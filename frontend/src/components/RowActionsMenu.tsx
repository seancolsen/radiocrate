import { useEffect, useMemo, useState, type JSX } from "react";
import { Icons } from "../icons";
import {
  fetchCreditedArtists,
  fetchTrackAlbumIds,
  type CreditedArtist,
} from "../query/relatedRecords";
import { listActions, recordIds, type ActionGroup } from "../record/actions";
import {
  deletableGroup,
  selectResultBase,
  type RecordGroup,
  type RecordRef,
} from "../stores/app";
import { useApp } from "../stores/react";
import RecordActionItems from "./RecordActionItems";
import {
  MenuItem,
  MenuLoader,
  MenuNote,
  MenuSeparator,
  MenuSubmenu,
} from "./ui/Menu";

/** A result row's context-menu body, over the records its rows identify (one
 * group per table — a track row joined to its album offers both):
 *
 * - the actions offered on those records (`record/actions.ts`): the custom
 *   ones ("Play", "Queue", "Rate…" and "Add to playlist…" for tracks, "Show
 *   tracks" for albums, …), then the common ones ("Edit", "Delete…") — each
 *   naming its table when the rows carry more than one;
 * - "Remove from playlist", on a playlist's page;
 * - the records they lead to ({@link RecordNavigation}): the artists credited
 *   on tracks or albums, and a track's album — each a submenu offering the
 *   actions for *its* records, so the user can walk from record to record;
 * - the "Select multiple" entry that turns multi-select mode on.
 *
 * The same body backs the multi-select toolbar's actions menu, which acts on
 * the whole selection; it passes no `onSelectMultiple`, because that mode is
 * already on. A row identifying nothing then leaves the menu with only "Select
 * multiple" to offer, which is still worth raising — that's how a touch device
 * reaches multi-select on results whose rows aren't editable. */
export default function RowActionsMenu(props: {
  tabId: string;
  /** The rows' records, by table (see `recordGroupsForRows`). */
  groups: readonly RecordGroup[];
  /** The rows themselves, when they're tracks: what the tracks' actions play,
   * queue and add to a playlist from, so playback can carry on along them.
   * Omitted otherwise, when those act on the tracks by id. */
  trackRows?: Iterable<number>;
  /** Removes the rows' entries from the playlist whose page they're on.
   * Omitted anywhere else, which hides the entry. */
  onRemoveFromPlaylist?: () => void;
  /** Omitted when multi-select mode is already on, which hides the entry. */
  onSelectMultiple?: () => void;
}): JSX.Element {
  const { tabId, groups, trackRows } = props;
  const base = useApp((s) => selectResultBase(s, tabId));
  const rows = useMemo(
    () => (trackRows ? [...trackRows].sort((a, b) => a - b) : undefined),
    [trackRows],
  );
  const listing = useMemo(() => {
    // The selection's commands act on these records: the one deleting
    // records, on one table's of them.
    const lead = deletableGroup(groups, base);
    return listActions({
      tabId,
      place: "results",
      groups: groups.map((group): ActionGroup => ({
        ...group,
        rows: group.table === "track" ? rows : undefined,
        selection: group === lead ? "lead" : "member",
      })),
    });
  }, [tabId, groups, base, rows]);
  const navigation = navigationFor(groups);
  const anyActions = listing.custom.length + listing.common.length > 0;
  return (
    <>
      <RecordActionItems listing={listing} />
      {props.onRemoveFromPlaylist && (
        <>
          {anyActions && <MenuSeparator />}
          <MenuItem
            icon={Icons.Delete}
            label="Remove from playlist"
            command="playlist.remove_selected_tracks"
            onClick={props.onRemoveFromPlaylist}
          />
        </>
      )}
      {navigation.length > 0 && (
        <>
          <MenuSeparator />
          <RecordNavigation tabId={tabId} navigation={navigation} />
        </>
      )}
      {props.onSelectMultiple && (
        <>
          {(anyActions || props.onRemoveFromPlaylist) && <MenuSeparator />}
          <MenuItem
            icon={Icons.SelectMultiple}
            label="Select multiple"
            onClick={props.onSelectMultiple}
          />
        </>
      )}
    </>
  );
}

/** What {@link RowActionsMenu} offers for records the rows lead to rather
 * than carry (an artist credited on a track, the track's album) — the body of
 * the submenu leading to them: their actions, then the records *they* lead
 * to. */
function RecordMenu(props: {
  tabId: string;
  groups: readonly RecordGroup[];
}): JSX.Element {
  const { tabId, groups } = props;
  const listing = useMemo(
    () => listActions({ tabId, place: "related", groups }),
    [tabId, groups],
  );
  const navigation = navigationFor(groups);
  return (
    <>
      <RecordActionItems listing={listing} />
      {navigation.length > 0 && (
        <>
          <MenuSeparator />
          <RecordNavigation tabId={tabId} navigation={navigation} />
        </>
      )}
    </>
  );
}

/** A submenu leading from some records to others: the artists credited on
 * `from` (tracks or albums), or the album of `from` (tracks). */
interface Navigation {
  kind: "artists" | "album";
  from: RecordGroup;
}

/** The submenus leading on from `groups`. A row carrying both a track and its
 * album already offers the album's own entries, so it isn't offered again as
 * the track's "Album"; and it lists the track's artists, as the narrower of
 * the two "Artists". */
function navigationFor(groups: readonly RecordGroup[]): Navigation[] {
  const tracks = groups.find((group) => group.table === "track");
  const albums = groups.find((group) => group.table === "album");
  const navigation: Navigation[] = [];
  const credited = tracks ?? albums;
  if (credited) navigation.push({ kind: "artists", from: credited });
  if (tracks && !albums) navigation.push({ kind: "album", from: tracks });
  return navigation;
}

function RecordNavigation(props: {
  tabId: string;
  navigation: readonly Navigation[];
}): JSX.Element {
  return (
    <>
      {props.navigation.map((nav) =>
        nav.kind === "artists" ? (
          <MenuSubmenu key={nav.kind} icon={Icons.Artists} label="Artists">
            <CreditedArtists tabId={props.tabId} from={nav.from} />
          </MenuSubmenu>
        ) : (
          <MenuSubmenu key={nav.kind} icon={Icons.Album} label="Album">
            <TrackAlbum tabId={props.tabId} tracks={nav.from.records} />
          </MenuSubmenu>
        ),
      )}
    </>
  );
}

/** A lookup's progress. */
type Loaded<T> =
  { status: "loading" } | { status: "ready"; value: T } | { status: "error" };

/** Runs `load` on `records`' ids as the calling submenu opens (it's mounted
 * then), and again should they change. `load` has to be stable — a
 * module-level function. */
function useLookup<T>(
  load: (ids: readonly string[], schemaJson: string) => Promise<T>,
  records: readonly RecordRef[],
): Loaded<T> {
  const schemaJson = useApp((s) => s.schema.json);
  const [loaded, setLoaded] = useState<Loaded<T>>({ status: "loading" });
  useEffect(() => {
    if (schemaJson === undefined) return;
    let live = true;
    load(recordIds(records), schemaJson).then(
      (value) => {
        if (live) setLoaded({ status: "ready", value });
      },
      (err: unknown) => {
        console.error("row menu lookup failed", err);
        if (live) setLoaded({ status: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, [load, records, schemaJson]);
  return loaded;
}

const loadTrackArtists = (ids: readonly string[], schemaJson: string) =>
  fetchCreditedArtists("track", ids, schemaJson);
const loadAlbumArtists = (ids: readonly string[], schemaJson: string) =>
  fetchCreditedArtists("album", ids, schemaJson);

/** The "Artists" submenu's rows: every artist credited on `from`'s records,
 * best-credited first, each a submenu of its own entries. */
function CreditedArtists(props: {
  tabId: string;
  from: RecordGroup;
}): JSX.Element {
  const loaded = useLookup(
    props.from.table === "track" ? loadTrackArtists : loadAlbumArtists,
    props.from.records,
  );
  return (
    <MenuLoader loading={loaded.status === "loading"}>
      {loaded.status === "error" ? (
        <MenuNote text="Couldn't load artists" />
      ) : loaded.status === "ready" && loaded.value.length === 0 ? (
        <MenuNote text="No artists" />
      ) : (
        loaded.status === "ready" &&
        loaded.value.map((artist) => (
          <ArtistSubmenu key={artist.id} tabId={props.tabId} artist={artist} />
        ))
      )}
    </MenuLoader>
  );
}

/** One credited artist, named, opening onto the entries for that artist. */
function ArtistSubmenu(props: {
  tabId: string;
  artist: CreditedArtist;
}): JSX.Element {
  const groups: RecordGroup[] = [
    { table: "artist", records: [idRecord("artist", props.artist.id)] },
  ];
  return (
    <MenuSubmenu icon={Icons.Artist} label={props.artist.name}>
      <RecordMenu tabId={props.tabId} groups={groups} />
    </MenuSubmenu>
  );
}

const loadTrackAlbums = async (ids: readonly string[], schemaJson: string) =>
  (await fetchTrackAlbumIds(ids, schemaJson)).map((id) =>
    idRecord("album", id),
  );

/** The "Album" submenu's rows: the entries for the album the `tracks` are on —
 * or for every album they're on, as the menu's entries for several rows act
 * on all of them. */
function TrackAlbum(props: {
  tabId: string;
  tracks: readonly RecordRef[];
}): JSX.Element {
  const loaded = useLookup(loadTrackAlbums, props.tracks);
  return (
    <MenuLoader loading={loaded.status === "loading"}>
      {loaded.status === "error" ? (
        <MenuNote text="Couldn't load album" />
      ) : loaded.status === "ready" && loaded.value.length === 0 ? (
        <MenuNote text="No album" />
      ) : (
        loaded.status === "ready" && (
          <RecordMenu
            tabId={props.tabId}
            groups={[{ table: "album", records: loaded.value }]}
          />
        )
      )}
    </MenuLoader>
  );
}

/** The record of `table` whose `id` is `id`. */
function idRecord(table: string, id: string): RecordRef {
  return { table, key: [{ column: "id", value: id }] };
}
