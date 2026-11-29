import { useEffect, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";
import type { AttachmentRow } from "api-client";
import { Icons } from "../../icons";
import {
  formatBytes,
  formatDimensions,
  mimeLabel,
} from "../../query/attachments";
import IconButton from "../ui/IconButton";
import { useFocusTrap } from "../ui/useFocusTrap";
import IconLink from "../ui/IconLink";

/** An image attachment, as big as the viewport lets it be, over a dark scrim:
 * the picture fitted to the window, with its type, size and dimensions,
 * Download attachment and a close × in a bar beneath (spec §4.3). Closes on
 * the ×, on a click on the scrim, and on Escape. Portaled, so it escapes the
 * record editor's scrolling and stacking.
 *
 * It shows the original. Once there are thumbnails (phase 3), it shows the
 * rung covering the viewport first (`thumbnailRung`) and swaps the original in
 * where that's larger and the browser draws it. */
export default function AttachmentLightbox(props: {
  attachment: AttachmentRow;
  /** Where the picture is served. */
  src: string;
  /** Where the attachment downloads from, under its name. */
  downloadHref: string;
  /** What the picture is of: the record and field it's in. */
  title: string;
  onClose: () => void;
}): JSX.Element {
  const { attachment, onClose } = props;
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  // What the picture measured as it loaded, for an attachment whose record
  // doesn't know (until phase 3 records every image's).
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);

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
          src={props.src}
          alt={props.title}
          className="max-h-full max-w-full object-contain"
          onLoad={(e) =>
            setNatural({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            })
          }
        />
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
