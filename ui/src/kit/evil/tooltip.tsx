/*
 * EvilCharts (evilcharts.com) `ui/recharts-tooltip`. MIT, (c) 2026 Gurbinder.
 * Kept: the tooltip's anatomy and Tailwind classes (a label line, then one row per series: a small square of the
 * series colour, its name, its value at the row's end in tabular figures), the empty placeholder that stops the
 * tooltip animating in from the corner, the 200 ms glide between bars.
 * Changed: `cn` is our `cx`; the surface is `bg-popover` with our popover shadow instead of a border and
 * `shadow-xl` (a surface has a hairline or a shadow, never both); the value is sans, not mono, and can be
 * formatted; `extra` adds rows read from the hovered datum that are not drawn as a series (the number of posts
 * behind a day's views). The line and dashed indicators, the frosted variant, icons and the name-key lookups for
 * pie and radial charts are not taken.
 */
import * as React from "react";
import * as RechartsPrimitive from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";

import { cx as cn } from "../../ui/cx";
import { getColorsCount, useChart } from "./chart";

type TooltipRoundness = "sm" | "md" | "lg";

const roundnessMap: Record<TooltipRoundness, string> = {
  sm: "rounded-sm",
  md: "rounded-md",
  lg: "rounded-lg",
};

/** A row that is not a series: its label and the key to read from the hovered datum. */
export type TooltipExtra = { key: string; label: React.ReactNode };

type ContentProps = {
  hideLabel?: boolean;
  hideIndicator?: boolean;
  roundness?: TooltipRoundness;
  className?: string;
  labelClassName?: string;
  /** Formats the label line (the category under the pointer). */
  formatLabel?: (label: string) => React.ReactNode;
  /** Formats a value; the default groups digits. */
  formatValue?: (value: number, key: string) => React.ReactNode;
  extra?: TooltipExtra[];
} & Partial<Pick<RechartsPrimitive.DefaultTooltipContentProps<ValueType, NameType>, "payload" | "label">> & { active?: boolean };

function ChartTooltipContent({ active, payload, className, hideLabel = false, hideIndicator = false, label, labelClassName, formatLabel, formatValue, extra = [], roundness = "md" }: ContentProps) {
  const { config } = useChart();

  if (!active || !payload?.length) {
    // Empty tooltip - to prevent position getting 0.0 so it doesnt animate tooltip every time from 0.0 origin
    // It is as wide as a real one, so the first tooltip at the right edge is placed with the right size.
    return <span className="block min-w-40 p-4" />;
  }

  const shown = (value: unknown, key: string) => (typeof value === "number" ? (formatValue ? formatValue(value, key) : value.toLocaleString()) : String(value));
  const datum = payload[0]?.payload as Record<string, unknown> | undefined;
  const tooltipLabel = hideLabel || label === undefined ? null : <div className={cn("font-medium", labelClassName)}>{formatLabel ? formatLabel(String(label)) : (config[String(label)]?.label ?? label)}</div>;

  return (
    <div className={cn("bg-popover text-foreground shadow-popover grid min-w-32 items-start gap-1.5 px-2.5 py-1.5 text-xs", roundnessMap[roundness], className)}>
      {tooltipLabel}
      <div className="grid gap-1.5">
        {payload
          .filter((item) => item.type !== "none")
          .map((item, index) => {
            const key = `${item.name ?? item.dataKey ?? "value"}`;
            const itemConfig = config[key];
            // Get colors count for this item to determine gradient vs solid
            const colorsCount = itemConfig ? getColorsCount(itemConfig) : 1;

            return (
              <div key={index} className="flex w-full flex-wrap items-center gap-2">
                {!hideIndicator && <div className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={getIndicatorColorStyle(key, colorsCount)} />}
                <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                  <span className="text-muted-foreground">{itemConfig?.label ?? item.name}</span>
                  {item.value != null && <span className="text-foreground font-medium tabular-nums">{shown(item.value, key)}</span>}
                </div>
              </div>
            );
          })}
        {extra.map((row) => (
          <div key={row.key} className="flex w-full flex-wrap items-center gap-2">
            {!hideIndicator && <div className="h-2.5 w-2.5 shrink-0" />}
            <div className="flex flex-1 items-center justify-between gap-4 leading-none">
              <span className="text-muted-foreground">{row.label}</span>
              <span className="text-foreground font-medium tabular-nums">{shown(datum?.[row.key], row.key)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function getIndicatorColorStyle(dataKey: string, colorsCount: number): React.CSSProperties {
  if (colorsCount <= 1) {
    return { background: `var(--color-${dataKey}-0)` };
  }

  // Multiple colors: create linear gradient with evenly distributed stops
  const stops = Array.from({ length: colorsCount }, (_, index) => {
    const offset = (index / (colorsCount - 1)) * 100;
    return `var(--color-${dataKey}-${index}) ${offset}%`;
  }).join(", ");

  return { background: `linear-gradient(to right, ${stops})` };
}

const ChartTooltip = ({ animationDuration = 200, ...props }: React.ComponentProps<typeof RechartsPrimitive.Tooltip>) => <RechartsPrimitive.Tooltip animationDuration={animationDuration} {...props} />;

export { ChartTooltip, ChartTooltipContent };
export type { TooltipRoundness };
