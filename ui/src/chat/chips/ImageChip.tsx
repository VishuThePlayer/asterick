import { ImageIcon, X } from "lucide-react";
import { useRef, useState } from "react";

import { Popover } from "../../kit/arc/Popover";
import { setComposerExtras, useComposerExtras } from "../composerState";
import { ASPECTS, ratioOf } from "../parts/imageReducer";
import { loadImageParts } from "../parts/ImageParts";
import type { ChipProps } from "./index";
import "../parts/image-card.css";

const NAMES: Record<string, string> = { "16:9": "Wide", "1:1": "Square", "4:5": "Portrait", "3:2": "Photo", "2:3": "Tall" };

/** A ratio drawn as itself: a small outlined rectangle, the longer side 22 px. */
function RatioMark({ aspect }: { aspect: string }) {
  const [w, h] = ratioOf(aspect);
  const scale = 22 / Math.max(w, h);
  return <span className="ratio-mark" aria-hidden style={{ width: Math.round(w * scale), height: Math.round(h * scale) }} />;
}

/**
 * The Image chip: with it on, the message is a drawing request sent straight to Gemini's image mode (no chat-model
 * step, one request). Its menu is the five ratios, each drawn as its own shape. On a new chat the pick is held (keyed
 * as chat 0) and the first message is drawn, like the folder chip's pick is saved with it.
 */
export function ImageChip({ session, choice, disabled }: ChipProps) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const extras = useComposerExtras(session);
  if (choice.private) return null;
  const on = extras.image;
  const pick = (aspect: string) => {
    setComposerExtras(session, { image: true, aspect });
    setOpen(false);
  };
  return (
    <>
      <span className={on ? "image-chip image-chip-on" : "image-chip"}>
        <button
          ref={chip}
          type="button"
          className="choice-chip"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-pressed={on}
          title={on ? "The next message draws a picture. Pick the shape here" : "Draw a picture with Gemini instead of answering"}
          disabled={disabled}
          onClick={() => {
            // The picture card will be needed: its chunk is fetched now, not when the first picture comes.
            void loadImageParts();
            setOpen((was) => !was);
          }}
        >
          {on ? <RatioMark aspect={extras.aspect} /> : <ImageIcon aria-hidden />}
          <span>{on ? `Image ${extras.aspect}` : "Image"}</span>
        </button>
        {on && (
          <button type="button" className="image-chip-off" aria-label="Turn the Image chip off" title="Back to chat" onClick={() => setComposerExtras(session, { image: false })}>
            <X aria-hidden size={12} />
          </button>
        )}
      </span>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Picture shape" className="choice-panel image-panel">
        <p className="choice-note">The next message is drawn by Gemini in image mode, in one request. Pick the shape:</p>
        <div className="ratio-grid" role="radiogroup" aria-label="Shape">
          {ASPECTS.map((aspect) => (
            <button key={aspect} type="button" role="radio" aria-checked={on && extras.aspect === aspect} className="ratio-option" onClick={() => pick(aspect)}>
              <span className="ratio-box">
                <RatioMark aspect={aspect} />
              </span>
              <span className="ratio-name">{NAMES[aspect]}</span>
              <span className="ratio-value">{aspect}</span>
            </button>
          ))}
        </div>
        <p className="choice-note">Gemini does not always keep the shape; the card shows the real one.</p>
      </Popover>
    </>
  );
}
