import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type JSX,
} from "react";
import { Icons, type IconComponent } from "../../icons";
import {
  isAttachmentId,
  thumbnailRungFor,
  thumbnailUrl,
} from "../../query/attachments";
import type { ThumbnailFormatter } from "../../query/format";
import {
  fitPicture,
  glyphFor,
  glyphSide,
  thumbnailLoader,
  type GlyphName,
  type Thumbnail,
  type ThumbnailBitmap,
} from "../../grid/thumbnails";
import { cx } from "../ui/cx";

// One attachment's thumbnail in the DOM, drawn as the results grid draws one
// in a row (`CanvasGrid.drawThumbnail`): from the loader the grids share
// (`grid/thumbnails.ts`), so a picture the grid has fetched is here at once,
// and one fetched here is cached for the grid. A box of `size` px, its
// placeholder until the picture arrives, then the picture fit as `fit` says,
// or the glyph standing for one there's no picture of.

/** The record editor's icons for the grid's glyphs: the same Material
 * Symbols. */
const GLYPH_ICONS: Record<GlyphName, IconComponent> = {
  missing: Icons.AttachmentMissing,
  pdf: Icons.AttachmentPdf,
  document: Icons.AttachmentGeneric,
};

/** What a value that can't be an attachment's id shows, as the grid does. */
const MISSING: Thumbnail = { kind: "missing" };

const NO_SUBSCRIPTION = () => {};

/** Attachment `id`'s thumbnail in a `size`-wide square box. */
export default function AttachmentThumbnail(props: {
  id: string;
  size: number;
  fit: ThumbnailFormatter["fit"];
  className?: string;
  style?: CSSProperties;
}): JSX.Element {
  const { id, size, fit } = props;
  const dpr = window.devicePixelRatio || 1;
  const url = isAttachmentId(id)
    ? thumbnailUrl(id, thumbnailRungFor(size, fit, dpr))
    : null;
  const loader = thumbnailLoader();
  // The loader as an external store: wanting the one thumbnail is
  // subscribing, and its arrival is the change.
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (url === null) return NO_SUBSCRIPTION;
      const client = {};
      loader.want(client, [url], onChange);
      return () => loader.forget(client);
    },
    [loader, url],
  );
  const thumbnail = useSyncExternalStore(subscribe, () =>
    url === null ? MISSING : loader.get(url),
  );

  const box = cx(
    // The grid's `THUMBNAIL_RADIUS`.
    "relative flex shrink-0 items-center justify-center overflow-hidden rounded-[3px]",
    props.className,
  );
  const style = { width: `${size}px`, height: `${size}px`, ...props.style };

  if (thumbnail?.kind === "picture") {
    return (
      <span className={box} style={style}>
        <Picture bitmap={thumbnail.bitmap} size={size} fit={fit} dpr={dpr} />
      </span>
    );
  }
  const Glyph = thumbnail ? GLYPH_ICONS[glyphFor(thumbnail)] : null;
  const side = glyphSide(size);
  return (
    // The grid's placeholder: `--edge`, at 0.3.
    <span className={cx(box, "bg-edge/30")} style={style}>
      {Glyph && (
        <Glyph
          className="text-ink-weak"
          style={{ width: `${side}px`, height: `${side}px` }}
        />
      )}
    </span>
  );
}

/** A decoded thumbnail, painted to a canvas covering its box at this screen's
 * density. */
function Picture(props: {
  bitmap: ThumbnailBitmap;
  size: number;
  fit: ThumbnailFormatter["fit"];
  dpr: number;
}): JSX.Element {
  const { bitmap, size, fit, dpr } = props;
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const rect = fitPicture(bitmap.width, bitmap.height, size, fit);
    if (!rect) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingQuality = "high";
    try {
      ctx.drawImage(
        bitmap as unknown as CanvasImageSource,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
      );
    } catch {
      // Closed as the loader's cache let it go: the box stays empty until
      // it's asked for again.
    }
  }, [bitmap, size, fit, dpr]);
  return <canvas ref={ref} className="block size-full" />;
}
