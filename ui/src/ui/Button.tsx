import { LoaderCircle, type LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
/** 28, 32 and 40 px tall. */
export type ButtonSize = "sm" | "md" | "lg";

type Look = { variant?: ButtonVariant; size?: ButtonSize };

/** The button look for anything that is not a `<button>`, such as a link. */
export function buttonClass({ variant = "secondary", size = "md" }: Look = {}): string {
  return cx("btn", `btn-${variant}`, `btn-${size}`);
}

type Props = ComponentProps<"button"> & Look & { icon?: LucideIcon; loading?: boolean };

/** While loading the label keeps its space, so the button never changes width. */
export function Button({ variant, size, icon: Icon, loading = false, disabled, className, children, type = "button", ...rest }: Props) {
  return (
    <button
      {...rest}
      type={type}
      className={cx(buttonClass({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
    >
      <span className="btn-content">
        {Icon && <Icon aria-hidden="true" />}
        {children}
      </span>
      {loading && <LoaderCircle className="btn-spinner spin" aria-hidden="true" />}
    </button>
  );
}
