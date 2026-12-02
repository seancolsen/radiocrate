import { useState, type JSX } from "react";
import { Icons } from "../icons";
import { previewPicture } from "../query/attachments";
import type { CoverSearchAlbum } from "../stores/app/state";
import { useApp, useAppActions } from "../stores/react";
import { Checkbox } from "./ui/Checkbox";
import { Modal } from "./ui/Modal";
import { cx } from "./ui/cx";

/** How many albums the dialog is on, as it says it. */
function albumsLabel(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "album" : "albums"}`;
}

/** The "Find cover art…" dialog, raised by an album's action wherever it's
 * offered. The user checks where to look (the album's folder, its tracks'
 * embedded pictures), then Search looks for each album's cover in turn,
 * listing each album with how its search went, and the cover it found. A
 * cover found becomes the album's at once. The × closes it, stopping a search
 * after the album it's on. */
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
        <Channels />
        <ul
          aria-label="Albums"
          className="border-edge flex max-h-[50vh] flex-col overflow-y-auto rounded-md border py-1"
        >
          {search.albums.map((album) => (
            <AlbumRow
              key={album.id}
              album={album}
              choosing={search.phase === "choosing"}
            />
          ))}
        </ul>
      </div>
    </Modal>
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

/** One album in the dialog's list: its cover once found, its title, and how
 * its search went. Exported for the kitchen sink. */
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

/** The cover found for an album, small; an empty box until there is one. */
function CoverThumbnail(props: { album: CoverSearchAlbum }): JSX.Element {
  const [brokenId, setBrokenId] = useState<string | null>(null);
  const { cover } = props.album;
  const picture =
    cover !== null && cover.id !== brokenId
      ? previewPicture(cover, 32 * window.devicePixelRatio)
      : null;
  return (
    <span className="bg-edge/40 text-ink-weak flex size-8 shrink-0 items-center justify-center overflow-hidden rounded">
      {picture !== null && cover !== null ? (
        <img
          key={cover.id}
          src={picture.url}
          alt=""
          className="size-full object-cover"
          onError={() => setBrokenId(cover.id)}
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
  if (!search) return <></>;
  const searched = search.albums.filter(
    (a) => a.status !== "waiting" && a.status !== "searching",
  ).length;
  const found = search.albums.filter(
    (a) => a.status === "found" || a.status === "unchanged",
  ).length;
  const total = search.albums.length;
  if (search.phase === "choosing") {
    return (
      <button
        type="button"
        className="control bg-accent text-panel flex items-center gap-1.5 rounded-md disabled:opacity-40"
        disabled={!search.folder && !search.trackMetadata}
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
