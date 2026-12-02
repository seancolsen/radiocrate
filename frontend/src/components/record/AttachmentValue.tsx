import {
  useRef,
  useState,
  type DragEvent,
  type JSX,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { AttachmentRow } from "api-client";
import { Icons, type IconComponent } from "../../icons";
import {
  attachmentKind,
  contentUrl,
  downloadName,
  formatBytes,
  formatDimensions,
  isDrawableImage,
  mimeLabel,
  previewPicture,
  viewMode,
  type AttachmentKind,
} from "../../query/attachments";
import { nounFor } from "../../query/entityNames";
import type { AttachmentField } from "../../query/recordForm";
import {
  fieldItemId,
  selectAttachment,
  selectRecordDescriptor,
  VARIED,
  type RecordFormModel,
  type SharedValue,
} from "../../stores/recordForm";
import { useFormState } from "../../stores/react";
import IconButton from "../ui/IconButton";
import IconLink from "../ui/IconLink";
import { cx } from "../ui/cx";
import AttachmentLightbox from "./AttachmentLightbox";

// An attachment field's value in the record editor (spec §4.2): what it holds,
// the upload into it under way, and what can be done with it — view, download,
// replace and remove. It's also where content dropped from the desktop lands.

/** The icon standing for an attachment of each kind, where there's no picture
 * of it to show. */
const KIND_ICONS: Record<AttachmentKind, IconComponent> = {
  image: Icons.AttachmentImage,
  pdf: Icons.AttachmentPdf,
  audio: Icons.AttachmentAudio,
  video: Icons.AttachmentVideo,
  text: Icons.AttachmentText,
  generic: Icons.AttachmentGeneric,
};

/** The text button that starts an upload into an empty field. */
const UPLOAD_BUTTON_CLASS =
  "text-ink-weak hover:text-ink hover:bg-hover flex shrink-0 items-center gap-1 rounded px-1.5 text-xs/5";

/** The upload's progress: an accent bar filling a track, and the percentage. */
export function UploadProgress(props: {
  sent: number;
  total: number;
}): JSX.Element {
  const percent =
    props.total > 0
      ? Math.min(100, Math.round((props.sent / props.total) * 100))
      : 0;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span
        role="progressbar"
        aria-label="Upload progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="bg-edge h-1.5 min-w-16 flex-1 overflow-hidden rounded-full"
      >
        <span
          className="bg-accent block h-full rounded-full transition-[width]"
          style={{ width: `${percent}%` }}
        />
      </span>
      <span className="text-ink-weak w-9 shrink-0 text-right text-xs tabular-nums">
        {percent}%
      </span>
    </span>
  );
}

/** The outline a field wears while content is dragged over it. */
export const DROP_TARGET_CLASS =
  "outline-accent rounded-md outline-2 outline-offset-1 outline-dashed";

/** An attachment field's value, in every state of §4.2. */
export default function AttachmentValue(props: {
  model: RecordFormModel;
  recordId: string;
  field: AttachmentField;
  /** The column's value on the records: `undefined` until loaded, `VARIED`
   * when they disagree. */
  value: SharedValue;
  /** How many different attachments the records hold, while `VARIED`. */
  distinct: number;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  /** The triggers of the record actions the field offers (`FieldActions`):
   * among the held attachment's own buttons, or after an empty field's
   * "Upload…". */
  actions?: ReactNode;
}): JSX.Element | null {
  const { model, recordId, field, value } = props;
  const itemId = fieldItemId(recordId, field.key);
  const upload = useFormState(model, (s) => s.uploads[itemId]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  // Nothing loaded yet: nothing to show, as for any field.
  if (value === undefined) return null;

  /** Whether the field takes an upload: not while the records disagree, which
   * leaves them to its list of distinct attachments. */
  const accepts = value !== VARIED;
  const choose = () => inputRef.current?.click();
  const take = (content: File | undefined) => {
    if (content) model.uploadAttachment(recordId, field.key, content);
  };

  const isFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  const dropProps = accepts
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!isFiles(e)) return;
          e.preventDefault();
          setDragOver(true);
        },
        onDragOver: (e: DragEvent) => {
          if (!isFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (e: DragEvent) => {
          const next = e.relatedTarget;
          if (next instanceof Node && e.currentTarget.contains(next)) return;
          setDragOver(false);
        },
        onDrop: (e: DragEvent) => {
          if (!isFiles(e)) return;
          e.preventDefault();
          setDragOver(false);
          take(e.dataTransfer.files[0]);
        },
      }
    : {};

  let body: JSX.Element;
  if (upload?.status === "uploading") {
    body = (
      <>
        <UploadProgress sent={upload.sent} total={upload.total} />
        <IconButton
          icon={Icons.Close}
          label="Cancel upload"
          size="sm"
          tabIndex={-1}
          onClick={() => model.cancelUpload(recordId, field.key)}
        />
      </>
    );
  } else if (value === VARIED) {
    body = (
      <>
        <span className="control text-ink-weak cursor-default italic">
          {props.distinct} different attachments
        </span>
        {props.actions}
      </>
    );
  } else if (value === null || value === "") {
    body = (
      <>
        <span className="control text-ink-weak cursor-default">
          No attachment
        </span>
        <button
          type="button"
          tabIndex={-1}
          className={UPLOAD_BUTTON_CLASS}
          onMouseDown={(e) => e.preventDefault()}
          onClick={choose}
        >
          <Icons.Upload className="size-3.5" />
          Upload…
        </button>
        {props.actions}
      </>
    );
  } else {
    body = (
      <HeldAttachment
        model={model}
        recordId={recordId}
        field={field}
        id={value}
        onReplace={choose}
        actions={props.actions}
      />
    );
  }

  return (
    <div
      className={cx(
        "flex min-w-0 flex-1 items-center gap-1",
        dragOver && DROP_TARGET_CLASS,
      )}
      data-testid="attachment-value"
      onContextMenu={props.onContextMenu}
      {...dropProps}
    >
      {body}
      {/* Any type can be attached, so there's no `accept`. */}
      <input
        ref={inputRef}
        type="file"
        hidden
        aria-label={`Upload into ${field.label}`}
        onChange={(e) => {
          take(e.currentTarget.files?.[0]);
          e.currentTarget.value = "";
        }}
      />
    </div>
  );
}

/** An attachment the field holds: a picture of it, or an icon for its type,
 * with its details, and its actions at the row's end. */
function HeldAttachment(props: {
  model: RecordFormModel;
  recordId: string;
  field: AttachmentField;
  id: string;
  onReplace: () => void;
  actions?: ReactNode;
}): JSX.Element {
  const { model, recordId, field, id } = props;
  const attachment = useFormState(model, (s) => selectAttachment(s, id));
  const descriptor = useFormState(model, (s) =>
    selectRecordDescriptor(s, recordId),
  );
  const table = useFormState(model, (s) => s.records[recordId]?.table);
  // The content gone from disk shows as a picture that wouldn't load — the
  // one way the field learns of it. Keyed by the id, so another clears it.
  const [brokenId, setBrokenId] = useState<string | null>(null);
  // A thumbnail that wouldn't load: the content's gone, or it won't decode.
  // The original stands in if the browser draws it (and fails in turn if it's
  // gone), else the type's icon.
  const [thumbnailFailedId, setThumbnailFailedId] = useState<string | null>(
    null,
  );
  // What the original measured as it loaded, for a record that doesn't say:
  // an image the server can't decode, such as an AVIF.
  const [natural, setNatural] = useState<{
    id: string;
    w: number;
    h: number;
  } | null>(null);
  const [viewing, setViewing] = useState(false);

  const title = descriptor ?? nounFor(table ?? "", 1) ?? table ?? "";
  const name = downloadName(title, field.label);
  const missing = attachment === null || brokenId === id;

  const remove = (
    <IconButton
      icon={Icons.Clear}
      label="Remove attachment"
      size="sm"
      tabIndex={-1}
      onClick={() => model.clearField(recordId, field)}
    />
  );
  const replace = (
    <IconButton
      icon={Icons.Upload}
      label="Replace…"
      size="sm"
      tabIndex={-1}
      onClick={props.onReplace}
    />
  );

  if (missing) {
    return (
      <>
        <Icons.AttachmentMissing className="text-danger size-5 shrink-0" />
        <span className="control text-danger min-w-0 flex-1 cursor-default truncate">
          Attachment missing
        </span>
        {replace}
        {props.actions}
        {remove}
      </>
    );
  }

  const download = (
    <IconLink
      icon={Icons.Download}
      label="Download attachment"
      download
      href={contentUrl(id, name)}
      size="sm"
      tabIndex={-1}
    />
  );

  // Not read yet (or not readable): the field holds an attachment, and
  // everything but its details can be done with it.
  if (attachment === undefined) {
    return (
      <>
        <Icons.Attachment className="text-ink-weak size-5 shrink-0" />
        <span className="control text-ink-weak min-w-0 flex-1 cursor-default truncate">
          Attachment
        </span>
        {download}
        {replace}
        {props.actions}
        {remove}
      </>
    );
  }

  const drawable = isDrawableImage(attachment.mime);
  const picture =
    thumbnailFailedId === id
      ? drawable
        ? { url: contentUrl(id), original: true }
        : null
      : previewPicture(attachment, 64 * window.devicePixelRatio);
  const mode = viewMode(attachment.mime);
  const KindIcon = KIND_ICONS[attachmentKind(attachment.mime)];
  const measured = natural?.id === id ? natural : null;
  const width = attachment.width ?? measured?.w;
  const height = attachment.height ?? measured?.h;
  const details = [
    formatBytes(attachment.size),
    width !== undefined && height !== undefined
      ? formatDimensions(width, height)
      : null,
  ].filter((part) => part !== null);

  return (
    <>
      {picture ? (
        // The thumbnail covering 64 px on this screen, or the original where
        // there's none. A click views it, as the View button beside it does
        // for the keyboard.
        <span
          className="bg-edge/30 flex size-16 shrink-0 cursor-zoom-in items-center justify-center overflow-hidden rounded"
          onClick={() => setViewing(true)}
        >
          <img
            src={picture.url}
            alt=""
            className="max-h-full max-w-full object-contain"
            onLoad={(e) => {
              if (!picture.original) return;
              setNatural({
                id,
                w: e.currentTarget.naturalWidth,
                h: e.currentTarget.naturalHeight,
              });
            }}
            onError={() => {
              if (picture.original) setBrokenId(id);
              else setThumbnailFailedId(id);
            }}
          />
        </span>
      ) : (
        <span className="bg-edge/30 flex size-16 shrink-0 items-center justify-center rounded">
          <KindIcon className="text-ink-weak size-7" />
        </span>
      )}
      {/* What it is above what can be done with it: the row is narrow, and
          the details are worth their whole width. */}
      <span className="flex min-w-0 flex-1 cursor-default flex-col gap-0.5 pl-1">
        <span className="text-ink truncate text-sm">
          {mimeLabel(attachment.mime)}
        </span>
        <span className="text-ink-weak truncate text-xs">
          {details.join(" · ")}
        </span>
        <span className="-ml-0.5 flex items-center gap-0.5">
          {mode === "lightbox" && (
            <IconButton
              icon={Icons.ViewAttachment}
              label="View attachment"
              size="sm"
              tabIndex={-1}
              onClick={() => setViewing(true)}
            />
          )}
          {mode === "tab" && (
            <IconLink
              icon={Icons.ViewAttachment}
              label="View attachment"
              href={contentUrl(id)}
              newTab
              size="sm"
              tabIndex={-1}
            />
          )}
          {download}
          {replace}
          {props.actions}
          {remove}
        </span>
      </span>
      {viewing && (
        <AttachmentLightbox
          attachment={attachment}
          downloadHref={contentUrl(id, name)}
          title={name}
          onClose={() => setViewing(false)}
        />
      )}
    </>
  );
}

/** Why the last upload into a field was refused, under its row, with the ×
 * that dismisses it. Nothing when there's nothing to say. */
export function AttachmentUploadError(props: {
  model: RecordFormModel;
  recordId: string;
  field: AttachmentField;
}): JSX.Element | null {
  const { model, recordId, field } = props;
  const itemId = fieldItemId(recordId, field.key);
  const upload = useFormState(model, (s) => s.uploads[itemId]);
  if (upload?.status !== "failed") return null;
  return (
    <div
      role="alert"
      className="text-danger flex items-center gap-1 pb-1 pl-7 text-xs"
    >
      <p className="min-w-0 flex-1">{upload.error}</p>
      <IconButton
        icon={Icons.Close}
        label="Dismiss error"
        size="sm"
        tabIndex={-1}
        onClick={() => model.dismissUploadError(recordId, field.key)}
      />
    </div>
  );
}

/** One of the attachments the records disagree on, as a row of the field's
 * list of distinct values shows it: its type and details, compactly. */
export function AttachmentSummary(props: {
  model: RecordFormModel;
  id: string | null;
}): JSX.Element {
  const { model, id } = props;
  const attachment: AttachmentRow | null | undefined = useFormState(
    model,
    (s) => (id === null || id === "" ? undefined : selectAttachment(s, id)),
  );
  // A picture that wouldn't load gives way to the type's icon.
  const [failedId, setFailedId] = useState<string | null>(null);
  if (id === null || id === "") {
    return (
      <span className="control text-ink-weak min-w-0 flex-1 cursor-default truncate">
        No attachment
      </span>
    );
  }
  if (attachment === null) {
    return (
      <span className="control text-danger min-w-0 flex-1 cursor-default truncate">
        Attachment missing
      </span>
    );
  }
  const KindIcon = attachment
    ? KIND_ICONS[attachmentKind(attachment.mime)]
    : Icons.Attachment;
  const picture =
    attachment && failedId !== id
      ? previewPicture(attachment, 24 * window.devicePixelRatio)
      : null;
  return (
    <span className="flex min-w-0 flex-1 cursor-default items-center gap-1.5">
      {picture ? (
        <img
          src={picture.url}
          alt=""
          className="size-6 shrink-0 rounded object-cover"
          onError={() => setFailedId(id)}
        />
      ) : (
        <KindIcon className="text-ink-weak size-5 shrink-0" />
      )}
      <span className="text-ink truncate text-sm">
        {attachment
          ? `${mimeLabel(attachment.mime)} · ${formatBytes(attachment.size)}`
          : "Attachment"}
      </span>
    </span>
  );
}
