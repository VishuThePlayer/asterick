import { ArrowUp, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Props = {
  running: boolean;
  placeholder?: string;
  disabled?: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
};

/** Enter sends, Shift+Enter adds a line, and the box grows up to eight lines. */
export function Composer({ running, placeholder = "Message", disabled, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);

  const submit = () => {
    const value = text.trim();
    if (!value || running || disabled) return;
    setText("");
    onSend(value);
  };

  return (
    <div className="composer">
      <textarea
        ref={field}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label="Message"
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      {running ? (
        <button type="button" className="send stop" aria-label="Stop" onClick={onStop}>
          <Square aria-hidden="true" />
        </button>
      ) : (
        <button type="button" className="send" aria-label="Send message" disabled={!text.trim() || disabled} onClick={submit}>
          <ArrowUp aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
