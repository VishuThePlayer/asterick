import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from "react";
import { createPortal } from "react-dom";

import { imageUrl } from "../../api";
import type { ImagePart, ImageShot } from "./imageReducer";
import "./image-card.css";

export type GalleryItem = { shot: ImageShot; part: ImagePart };

type Props = {
  session: number;
  gallery: GalleryItem[];
  start: string;
  /** The model that drew each picture, when the list of the chat's pictures says. */
  models: Map<string, string | null>;
  onClose: () => void;
};

const MIN = 1;
const MAX = 6;

/**
 * The picture whole, from its original file, with the page dimmed behind it. Wheel or pinch zooms, drag pans, Left and
 * Right walk the chat's pictures, Escape closes and the focus goes back to the card. It grows out of the card's own
 * picture (a shared layout id), and simply fades under reduced motion.
 */
export function ImageLightbox({ session, gallery, start, models, onClose }: Props) {
  const reduced = !!useReducedMotion();
  const [at, setAt] = useState(() => Math.max(0, gallery.findIndex((item) => item.shot.imageId === start)));
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; scale: number } | null>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const item = gallery[at];

  const reset = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };
  const go = useCallback(
    (step: number) => {
      if (gallery.length < 2) return;
      setAt((was) => (was + step + gallery.length) % gallery.length);
      setScale(1);
      setOffset({ x: 0, y: 0 });
    },
    [gallery.length],
  );

  useEffect(() => {
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft") go(-1);
      else if (event.key === "ArrowRight") go(1);
      else if (event.key === "Tab" && box.current) {
        // The focus stays inside while it is open.
        const stops = [...box.current.querySelectorAll<HTMLElement>("button")];
        const first = stops[0];
        const last = stops.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [go, onClose]);

  if (!item) return null;
  const zoomTo = (next: number) => {
    const clamped = Math.min(MAX, Math.max(MIN, next));
    setScale(clamped);
    if (clamped === 1) setOffset({ x: 0, y: 0 });
  };
  const onWheel = (event: WheelEvent) => zoomTo(scale * Math.exp(-event.deltaY / 400));
  const onDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointers.current.values()];
    if (points.length === 2 && points[0] && points[1]) {
      pinch.current = { distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y), scale };
      drag.current = null;
    } else if (scale > 1) {
      drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
      setDragging(true);
    }
  };
  const onMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointers.current.values()];
    if (pinch.current && points.length === 2 && points[0] && points[1]) {
      zoomTo((pinch.current.scale * Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)) / Math.max(pinch.current.distance, 1));
    } else if (drag.current) {
      setOffset({ x: drag.current.ox + event.clientX - drag.current.x, y: drag.current.oy + event.clientY - drag.current.y });
    }
  };
  const onUp = (event: ReactPointerEvent<HTMLImageElement>) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) {
      drag.current = null;
      setDragging(false);
    }
  };
  const { shot, part } = item;
  const model = models.get(shot.imageId);

  return createPortal(
    <motion.div
      ref={box}
      className="img-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Picture: ${part.prompt}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0.15 : 0.22 }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="img-lightbox-stage" onClick={(event) => event.target === event.currentTarget && onClose()} onWheel={onWheel}>
        <button ref={close} type="button" className="img-lightbox-close" aria-label="Close" onClick={onClose}>
          <X aria-hidden size={18} />
        </button>
        {gallery.length > 1 && (
          <>
            <button type="button" className="img-lightbox-nav prev" aria-label="Previous picture" onClick={() => go(-1)}>
              <ChevronLeft aria-hidden size={20} />
            </button>
            <button type="button" className="img-lightbox-nav next" aria-label="Next picture" onClick={() => go(1)}>
              <ChevronRight aria-hidden size={20} />
            </button>
          </>
        )}
        <motion.img
          key={shot.imageId}
          layoutId={reduced ? undefined : `img-${shot.imageId}`}
          src={imageUrl(session, shot.imageId)}
          alt={part.prompt}
          draggable={false}
          data-dragging={dragging || undefined}
          style={{ x: offset.x, y: offset.y, scale }}
          transition={{ duration: reduced ? 0 : 0.35, ease: [0.22, 1, 0.36, 1] }}
          onDoubleClick={() => (scale > 1 ? reset() : zoomTo(2))}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
      </div>
      <div className="img-lightbox-strip">
        <p title={part.prompt}>{part.prompt}</p>
        <span>{shot.width && shot.height ? `${shot.width} × ${shot.height}` : part.aspect}</span>
        {model && <span>{model}</span>}
        {gallery.length > 1 && (
          <span>
            {at + 1} / {gallery.length}
          </span>
        )}
      </div>
    </motion.div>,
    document.body,
  );
}
