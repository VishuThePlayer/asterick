import { ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";

import { cx } from "./cx";

type Invalid = { invalid?: boolean };

export function Input({ invalid, className, type = "text", ...rest }: ComponentProps<"input"> & Invalid) {
  return <input {...rest} type={type} className={cx("field", className)} aria-invalid={invalid || undefined} />;
}

export function Textarea({ invalid, className, ...rest }: ComponentProps<"textarea"> & Invalid) {
  return <textarea {...rest} className={cx("field field-area", className)} aria-invalid={invalid || undefined} />;
}

export function Select({ invalid, className, children, ...rest }: ComponentProps<"select"> & Invalid) {
  return (
    <span className={cx("select", className)}>
      <select {...rest} className="field" aria-invalid={invalid || undefined}>
        {children}
      </select>
      <ChevronDown aria-hidden="true" />
    </span>
  );
}
