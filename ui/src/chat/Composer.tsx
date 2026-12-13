import { ChatComposer } from "../kit/arc/ChatComposer";

type Props = {
  running: boolean;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
};

/** Enter sends, Shift+Enter adds a line, the box grows up to eight lines, and the button stops a reply while one is written. */
export function Composer({ running, placeholder = "Message", disabled, autoFocus, onSend, onStop }: Props) {
  return <ChatComposer className="composer" running={running} placeholder={placeholder} disabled={disabled} autoFocus={autoFocus} onSend={onSend} onStop={onStop} />;
}
