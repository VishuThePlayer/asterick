/*
 * affectUI Form Field (the -clean variant). MIT, (c) 2026 Florian Höller (adfects).
 * Kept: the frame around any one control (a label tied to it, a quiet hint, an error that takes the hint's place so
 * nothing below moves, the message arriving with a 260 ms settle), the wiring it hands the control (id,
 * aria-describedby, aria-invalid, aria-labelledby for controls a <label> cannot name, disabled), a control given as
 * one element or as a function of that wiring, and its single-file shape with the styles injected once.
 * Changed: `layout="row"` sets label, control and message side by side on one line, for a table of settings (columns
 * from --fld-columns); the "Optional" spot beside the label takes any quiet note (`aside`); the required mark and
 * the counter are out, nothing here uses them; `shake` replays transitions.dev's error shake on the control when a
 * value is refused. Colours and type are our tokens.
 */
import { cloneElement, isValidElement, useEffect, useId, useRef, type ComponentPropsWithRef, type ReactElement, type ReactNode } from "react";

import "../transitions/transitions.css";

/** What the field hands its control: spread it onto the element that takes focus. */
export type FormFieldControlProps = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  /** The label's id, for controls a <label> cannot name, like a group of checkboxes: pass it as aria-labelledby. */
  labelId: string;
  disabled?: boolean;
};

export type FormFieldProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  /** Shown before the control and tied to it. */
  label?: ReactNode;
  /** A quiet note beside the label. */
  aside?: ReactNode;
  /** A quiet line for the control; the error takes its place while there is one. */
  hint?: ReactNode;
  /** Marks the control invalid and shows this in place of the hint; true marks it without a message. */
  error?: ReactNode;
  /** Dims the field and disables the control. */
  disabled?: boolean;
  /** The control's id; it keeps its own id if it has one, otherwise one is made up. */
  htmlFor?: string;
  /** "stack": label, control, message under each other. "row": side by side on one line. */
  layout?: "stack" | "row";
  /** Change it to shake the control once: a refused value. */
  shake?: number;
  /** One control element (it gets the ids and aria attributes) or a function that spreads them where they belong. */
  children: ReactElement | ((control: FormFieldControlProps) => ReactNode);
};

/** transitions.dev "Error state shake", its orchestration: replay from a clean baseline, then drop the class. */
function replayShake(node: HTMLElement) {
  const style = getComputedStyle(node);
  const ms = (name: string, fallback: number) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };
  node.classList.remove("is-shaking");
  void node.offsetWidth; // a reflow, so the animation starts again
  node.classList.add("is-shaking");
  return window.setTimeout(() => node.classList.remove("is-shaking"), ms("--shake-dur-a", 80) * 2 + ms("--shake-dur-b", 60) * 2 + 20);
}

export function FormField({ label, aside, hint, error, disabled = false, htmlFor, layout = "stack", shake, className, children, ...rest }: FormFieldProps) {
  const autoId = useId();
  const child = typeof children === "function" ? null : isValidElement<Record<string, unknown>>(children) ? children : null;
  const childProps = child?.props ?? {};

  const controlId = (typeof childProps.id === "string" && childProps.id) || htmlFor || `${autoId}-control`;
  const labelId = `${autoId}-label`;
  const messageId = `${autoId}-message`;

  const invalid = Boolean(error);
  // Only text or elements count: error={true} marks the control invalid without leaving an empty line.
  const message = shows(error) ? error : shows(hint) ? hint : null;
  const describedBy = [typeof childProps["aria-describedby"] === "string" ? childProps["aria-describedby"] : null, message ? messageId : null].filter(Boolean).join(" ") || undefined;
  const control: FormFieldControlProps = { id: controlId, "aria-describedby": describedBy, "aria-invalid": invalid || undefined, labelId, disabled: disabled || undefined };

  let body: ReactNode = null;
  if (typeof children === "function") body = children(control);
  else if (child) {
    const tag = typeof child.type === "string" ? child.type : null;
    const native = tag !== null && NATIVE.includes(tag);
    const named = childProps["aria-label"] != null || childProps["aria-labelledby"] != null;
    body = cloneElement(child, {
      id: controlId,
      "aria-describedby": describedBy,
      "aria-invalid": invalid || childProps["aria-invalid"] || undefined,
      // A <div role="group"> and the like cannot be named by a <label>: point at it instead.
      ...(tag !== null && !native && !named && label != null ? { "aria-labelledby": labelId } : null),
      ...(disabled ? { disabled: true } : null),
    });
  }

  const shell = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (shake === undefined || !shell.current) return;
    const timer = replayShake(shell.current);
    return () => window.clearTimeout(timer);
  }, [shake]);

  return (
    <div {...rest} className={["ui-fld", className].filter(Boolean).join(" ")} data-layout={layout} data-invalid={invalid || undefined} data-disabled={disabled || undefined}>
      {/* React 19 hoists this into <head> once, however many fields render. */}
      <style href="kit-affect-form-field" precedence="default">
        {css}
      </style>
      {label != null && (
        <div className="ui-fld__head">
          <label className="ui-fld__label" id={labelId} htmlFor={controlId}>
            {label}
          </label>
          {shows(aside) && <span className="ui-fld__aside">{aside}</span>}
        </div>
      )}
      <div ref={shell} className="ui-fld__control t-input">
        {body}
      </div>
      {(message || layout === "row") && (
        <div className="ui-fld__foot">
          {/* The error swaps in where the hint was, so the form below does not move. */}
          {message && (
            <p className="ui-fld__message" id={messageId} key={shows(error) ? "error" : "hint"} dir="auto" role={shows(error) ? "alert" : undefined}>
              {message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Elements a <label for> names. */
const NATIVE = ["input", "select", "textarea"];
/** Text or an element: not true, false, null or an empty string. */
const shows = (value: ReactNode) => value != null && typeof value !== "boolean" && value !== "";

const css = /* css */ `
.ui-fld { --ui-fld-ease: var(--ease-out); display: flex; flex-direction: column; gap: 6px; min-width: 0; font: var(--t-ui); color: var(--text); }
.ui-fld[data-disabled] { opacity: 0.55; }
.ui-fld__head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.ui-fld__label { min-width: 0; font-weight: 500; color: var(--text); overflow-wrap: anywhere; cursor: default; }
.ui-fld__aside { flex: none; font: var(--t-meta); color: var(--text-3); }
.ui-fld__control { display: flex; min-width: 0; }
/* Beside or under the control: the hint, or the error in its place. */
.ui-fld__foot { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
.ui-fld__message { flex: 1; min-width: 0; margin: 0; font: var(--t-meta); color: var(--text-3); overflow-wrap: anywhere; animation: ui-fld-message 260ms var(--ui-fld-ease); }
.ui-fld[data-invalid] .ui-fld__message { color: var(--danger); }

/* A table of settings: one line, three columns. The label is a plain name here, not a heading. */
.ui-fld[data-layout="row"] { display: grid; grid-template-columns: var(--fld-columns, minmax(0, 1fr) auto minmax(0, 12rem)); align-items: center; gap: 0 16px; min-height: 44px; }
.ui-fld[data-layout="row"] .ui-fld__head { justify-content: space-between; gap: 12px; }
.ui-fld[data-layout="row"] .ui-fld__label { font-weight: 400; }
.ui-fld[data-layout="row"] .ui-fld__foot { align-items: center; }
.ui-fld[data-layout="row"] .ui-fld__message { text-wrap: balance; }

@keyframes ui-fld-message { from { opacity: 0; transform: translateY(-3px); filter: blur(2px); } }
@media (prefers-reduced-motion: reduce) { .ui-fld__message { animation-duration: 1ms; } }
`;
