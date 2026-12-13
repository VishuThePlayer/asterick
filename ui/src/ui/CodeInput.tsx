import { OtpInput } from "../kit/arc/OtpInput";

type Props = {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  length?: number;
  disabled?: boolean;
  invalid?: boolean;
  autoFocus?: boolean;
  /** Shows a code to be read, in the same boxes. */
  readOnly?: boolean;
  size?: "md" | "sm";
};

/** One box per character of a one-time code. Typing moves on, Backspace moves back, and a pasted or autofilled code spreads across the boxes. Arc's OTP input. */
export function CodeInput(props: Props) {
  return <OtpInput {...props} />;
}
