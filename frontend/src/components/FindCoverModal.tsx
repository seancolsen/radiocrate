import { useMemo, useState, type JSX } from "react";
import { Icons } from "../icons";
import {
  previewPicture,
  thumbnailRungFor,
  thumbnailUrl,
} from "../query/attachments";
import { coverSearchAlbums, type CoverSearchAlbum } from "../stores/app/state";
import { useApp, useAppActions } from "../stores/react";
import { Checkbox } from "./ui/Checkbox";
import { Modal } from "./ui/Modal";
import { cx } from "./ui/cx";

/** How many albums the dialog is on, as it says it. */
function albumsLabel(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "album" : "albums"}`;
}

/** The list's frame, around its albums or what stands in for them. */
const LIST_CLASS =
  "border-edge flex max-h-[50vh] flex-col overflow-y-auto rounded-md border py-1";

/** The "Find cover art…" dialog, raised by an album's action wherever it's
 * offered. The user checks whether to look for albums that already have a
 * cover too ("Re-fetch covers", unchecked as it opens, which leaves them out)
 * and where to look (the album's folder, its tracks' embedded pictures), then
 * Search looks for each album's cover in turn, listing each album with its
 * cover, how its search went, and the cover it found. A cover found becomes
 * the album's at once. The × closes it, stopping a search after the album
 * it's on. */
export default function FindCoverModal(): JSX.Element | null {
  const search = useApp((s) => s.coverSearch);
  const { closeCoverSearch } = useAppActions();
  if (!search) return null;
  return (
    <Modal
      title="Find cover art"
      subtitle={albumsLabel(search.albums.length)}
      onClose={closeCoverSearch}
      width="440px"
      footer={<Footer />}
    >
      <div className="flex flex-col gap-3">
        <Refetch />
        <Channels />
        <AlbumList />
      </div>
    </Modal>
  );
}

function Refetch(): JSX.Element {
  const refetch = useApp((s) => s.coverSearch?.refetch ?? false);
  const choosing = useApp((s) => s.coverSearch?.phase === "choosing");
  const { setCoverSearchRefetch } = useAppActions();
  return (
    <Checkbox
      label="Re-fetch covers"
      description="Find covers for albums that already have cover art"
      checked={refetch}
      disabled={!choosing}
      onChange={setCoverSearchRefetch}
    />
  );
}

/** The albums the search is on — not those that already have a cover, unless
 * it re-fetches them — or why there are none. */
function AlbumList(): JSX.Element | null {
  const search = useApp((s) => s.coverSearch);
  const albums = useMemo(
    () => (search ? coverSearchAlbums(search) : []),
    [search],
  );
  if (!search) return null;
  if (!search.loaded) {
    return (
      <div className={cx(LIST_CLASS, "h-11 items-center justify-center")}>
        <Icons.Spinner aria-label="Reading albums" className="size-4" />
      </div>
    );
  }
  if (albums.length === 0) {
    const total = search.albums.length;
    return (
      <p
        className={cx(
          LIST_CLASS,
          "text-ink-weak min-h-11 justify-center px-3 text-sm",
        )}
      >
        {total === 1
          ? "The album already has cover art."
          : `All ${albumsLabel(total)} already have cover art.`}
      </p>
    );
  }
  return (
    <ul aria-label="Albums" className={LIST_CLASS}>
      {albums.map((album) => (
        <AlbumRow
          key={album.id}
          album={album}
          choosing={search.phase === "choosing"}
        />
      ))}
    </ul>
  );
}

function Channels(): JSX.Element {
  const folder = useApp((s) => s.coverSearch?.folder ?? false);
  const trackMetadata = useApp((s) => s.coverSearch?.trackMetadata ?? false);
  const choosing = useApp((s) => s.coverSearch?.phase === "choosing");
  const { setCoverSearchChannel } = useAppActions();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-ink-weak mb-2 text-xs">Search</legend>
      <Checkbox
        label="Folder"
        description="Pictures in the album's folder"
        checked={folder}
        disabled={!choosing}
        onChange={(on) => setCoverSearchChannel("folder", on)}
      />
      <Checkbox
        label="Track metadata"
        description="Pictures embedded in the album's tracks"
        checked={trackMetadata}
        disabled={!choosing}
        onChange={(on) => setCoverSearchChannel("trackMetadata", on)}
      />
    </fieldset>
  );
}

/** What the dialog says of an album's search. */
function statusLabel(album: CoverSearchAlbum): string {
  switch (album.status) {
    case "waiting":
      return "Waiting";
    case "searching":
      return "Searching…";
    case "found":
      return album.source === "folder"
        ? "Found in folder"
        : "Found in track metadata";
    case "unchanged":
      return "Already its cover";
    case "notFound":
      return "Not found";
    case "failed":
      return "Failed";
  }
}

/** One album in the dialog's list: its cover (the one it had, until one is
 * found), its title, and how its search went. Exported for the kitchen sink. */
export function AlbumRow(props: {
  album: CoverSearchAlbum;
  choosing: boolean;
}): JSX.Element {
  const { album } = props;
  return (
    <li className="flex h-11 items-center gap-2.5 px-2">
      <CoverThumbnail album={album} />
      <span
        className={cx(
          "min-w-0 flex-1 truncate text-sm",
          album.title === null ? "text-ink-weak" : "text-ink",
        )}
      >
        {album.title ?? "Untitled album"}
      </span>
      {!props.choosing && (
        <span
          className={cx(
            "flex shrink-0 items-center gap-1.5 text-xs",
            album.status === "failed" ? "text-danger" : "text-ink-weak",
          )}
          title={album.error ?? undefined}
        >
          {album.status === "searching" && <Icons.Spinner className="size-4" />}
          {statusLabel(album)}
        </span>
      )}
    </li>
  );
}

/** An album's cover, small: the one found, or else the one it had; an empty
 * box when there's neither. */
function CoverThumbnail(props: { album: CoverSearchAlbum }): JSX.Element {
  const [brokenId, setBrokenId] = useState<string | null>(null);
  const { cover, current } = props.album;
  const dpr = window.devicePixelRatio;
  const shown =
    cover !== null
      ? {
          id: cover.id,
          url: previewPicture(cover, 32 * dpr)?.url ?? null,
        }
      : current !== null
        ? {
            id: current,
            url: thumbnailUrl(current, thumbnailRungFor(32, "cover", dpr)),
          }
        : null;
  return (
    <span className="bg-edge/40 text-ink-weak flex size-8 shrink-0 items-center justify-center overflow-hidden rounded">
      {shown !== null && shown.url !== null && shown.id !== brokenId ? (
        <img
          key={shown.id}
          src={shown.url}
          alt=""
          className="size-full object-cover"
          onError={() => setBrokenId(shown.id)}
        />
      ) : (
        <Icons.Album aria-hidden className="size-5 opacity-60" />
      )}
    </span>
  );
}

function Footer(): JSX.Element {
  const search = useApp((s) => s.coverSearch);
  const { startCoverSearch } = useAppActions();
  const albums = useMemo(
    () => (search ? coverSearchAlbums(search) : []),
    [search],
  );
  if (!search) return <></>;
  const searched = albums.filter(
    (a) => a.status !== "waiting" && a.status !== "searching",
  ).length;
  const found = albums.filter(
    (a) => a.status === "found" || a.status === "unchanged",
  ).length;
  const total = albums.length;
  if (search.phase === "choosing") {
    return (
      <button
        type="button"
        className="control bg-accent text-panel flex items-center gap-1.5 rounded-md disabled:opacity-40"
        disabled={total === 0 || (!search.folder && !search.trackMetadata)}
        onClick={() => void startCoverSearch()}
      >
        <Icons.FindCover className="size-4" />
        Search
      </button>
    );
  }
  return (
    <span
      role="status"
      className="text-ink-weak mr-auto flex items-center gap-2 text-sm"
    >
      {search.phase === "searching" ? (
        <>
          <Icons.Spinner className="size-4" />
          {`Searched ${searched.toLocaleString("en-US")} of ${albumsLabel(total)}`}
        </>
      ) : (
        `Found ${found.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${total === 1 ? "cover" : "covers"}`
      )}
    </span>
  );
}
