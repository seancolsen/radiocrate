import { useEffect, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";
import type { AttachmentRow } from "api-client";
import { Icons } from "../../icons";
import {
  formatBytes,
  formatDimensions,
  lightboxPictures,
  mimeLabel,
} from "../../query/attachments";
import IconButton from "../ui/IconButton";
import { useBackDismiss } from "../ui/useBackDismiss";
import { useFocusTrap } from "../ui/useFocusTrap";
import IconLink from "../ui/IconLink";

/** An image attachment, as big as the viewport lets it be, over a dark scrim:
 * the picture fitted to the window, with its type, size and dimensions,
 * Download attachment and a close × in a bar beneath (spec §4.3). Closes on
 * the ×, on a click on the scrim, and on Escape. Portaled, so it escapes the
 * record editor's scrolling and stacking.
 *
 * It shows the thumbnail on the rung covering the viewport first, then swaps
 * in the original once that has loaded, where it's larger and the browser
 * draws it (`lightboxPictures`). An image with no thumbnail (an AVIF) shows its
 * original from the start, and one whose thumbnail fails shows its original
 * instead. */
export default function AttachmentLightbox(props: {
  attachment: AttachmentRow;
  /** Where the attachment downloads from, under its name. */
  downloadHref: string;
  /** What the picture is of: the record and field it's in. */
  title: string;
  onClose: () => void;
}): JSX.Element {
  const { attachment, onClose } = props;
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  useBackDismiss(onClose);
  // For the viewport the lightbox opened on.
  const [pictures] = useState(() =>
    lightboxPictures(
      attachment,
      Math.max(window.innerWidth, window.innerHeight) * window.devicePixelRatio,
    ),
  );
  // Whether the original has taken the thumbnail's place: once loaded, or at
  // once if the thumbnail failed.
  const [swapped, setSwapped] = useState(false);
  // What the original measured as it loaded, for an attachment whose record
  // doesn't know: an image the server can't decode, such as an AVIF.
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const showsOriginal = pictures.firstIsOriginal || swapped;
  const src = swapped && pictures.original ? pictures.original : pictures.first;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const width = attachment.width ?? natural?.w;
  const height = attachment.height ?? natural?.h;
  const details = [
    mimeLabel(attachment.mime),
    formatBytes(attachment.size),
    width !== undefined && height !== undefined
      ? formatDimensions(width, height)
      : null,
  ].filter((part) => part !== null);

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={props.title}
      tabIndex={-1}
      className="fixed inset-0 z-[100] flex flex-col bg-black/85 outline-none"
    >
      <div
        className="flex min-h-0 flex-1 items-center justify-center p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <img
          src={src}
          alt={props.title}
          className="max-h-full max-w-full object-contain"
          onLoad={(e) => {
            if (!showsOriginal) return;
            setNatural({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            });
          }}
          onError={() => {
            if (pictures.original) setSwapped(true);
          }}
        />
        {pictures.original && !swapped && (
          // Loads the original out of sight, to take the thumbnail's place.
          <img
            src={pictures.original}
            alt=""
            hidden
            onLoad={(e) => {
              setNatural({
                w: e.currentTarget.naturalWidth,
                h: e.currentTarget.naturalHeight,
              });
              setSwapped(true);
            }}
          />
        )}
      </div>
      <div className="bg-panel border-edge flex shrink-0 items-center gap-2 border-t px-3 py-1.5">
        <div className="min-w-0 flex-1">
          <p className="text-ink truncate text-sm">{props.title}</p>
          <p className="text-ink-weak truncate text-xs">
            {details.join(" · ")}
          </p>
        </div>
        <IconLink
          icon={Icons.Download}
          label="Download attachment"
          download
          href={props.downloadHref}
        />
        <IconButton icon={Icons.Close} label="Close" onClick={onClose} />
      </div>
    </div>,
    document.body,
  );
}
