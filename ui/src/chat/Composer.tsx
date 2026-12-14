import { ImageIcon, X } from "lucide-react";
import type { ReactNode } from "react";

import { imageUrl } from "../api";
import { ChatComposer } from "../kit/arc/ChatComposer";
import { setComposerExtras, useComposerExtras } from "./composerState";

type Props = {
  running: boolean;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  /** The chip row under the box: model, thinking, the private lock. */
  footer?: ReactNode;
  /** The chat the box belongs to, for its attached pictures and the Image chip; null on the new-chat page. */
  session?: number | null;
};

/** Enter sends, Shift+Enter adds a line, the box grows up to eight lines, and the button stops a reply while one is written. */
export function Composer({ running, placeholder = "Message", disabled, autoFocus, onSend, onStop, footer, session = null }: Props) {
  const extras = useComposerExtras(session);
  const drawing = extras.image;
  return (
    <>
      {extras.attachments.length > 0 && session !== null && (
        <div className="composer-attachments" aria-label="Attached pictures">
          {extras.attachments.map((image) => (
            <span key={image} className="composer-attachment">
              <img src={imageUrl(session, image, "preview")} alt="" />
              <span className="composer-attachment-name">
                <ImageIcon aria-hidden size={12} />
                {image}
              </span>
              <button type="button" aria-label={`Remove ${image}`} title="Remove" onClick={() => setComposerExtras(session, (was) => ({ attachments: was.attachments.filter((item) => item !== image) }))}>
                <X aria-hidden size={12} />
              </button>
            </span>
          ))}
          {drawing && <span className="composer-attachment-note">Sent as the picture to edit</span>}
        </div>
      )}
      <ChatComposer
        className={drawing ? "composer composer-drawing" : "composer"}
        running={running}
        placeholder={drawing ? (extras.attachments.length ? "Describe the change to the picture" : "Describe the picture to draw") : placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        fill={extras.fill}
        onSend={onSend}
        onStop={onStop}
      />
      {footer}
    </>
  );
}
