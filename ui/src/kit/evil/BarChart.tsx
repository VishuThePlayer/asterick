/*
 * EvilCharts (evilcharts.com) `charts/recharts-bar-chart`. MIT, (c) 2026 Gurbinder.
 * Kept: the compound chart (a root that owns the data and the shared state; Bar, XAxis, YAxis, Grid and Tooltip
 * composed as children), the flat axes with no lines or tick marks, the dashed grid on the value axis only, the
 * custom bar shape with its hit rectangle, the grow-in from the baseline in a staggered order that is anchored to
 * the moment the chart mounted (so Recharts' remounts on hover never replay it), the hover highlight that leaves
 * the bar under the pointer at full strength and lets the others fall back, the buffer bar (the last, unfinished
 * point drawn hatched with an outline), the per-bar gradient and hatch definitions under their own ids, Recharts'
 * keyboard layer, and reduced motion turning the grow-in off.
 * Changed: a bar is square at the baseline and rounded at its data end, and stands on the baseline (the original
 * floats three pixels above it with four round corners); the bar is capped at 24 px; a bar that is highlighted
 * falls back to 40%, not 30%, so a small day can still be seen beside a large one. Not taken: stacking, the
 * horizontal layout, click selection, the legend, the brush, the background patterns, the duotone, gradient,
 * stripped and glowing fills, and the shimmer skeleton (the page shows its own while this code loads).
 */
import { motion, useReducedMotion } from "motion/react";
import { createContext, use, useId, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Bar as RechartsBar, BarChart as RechartsBarChart, CartesianGrid, Rectangle, XAxis as RechartsXAxis, YAxis as RechartsYAxis } from "recharts";
import type { RectRadius } from "recharts/types/shape/Rectangle";

import { type ChartConfig, ChartContainer, getColorsCount } from "./chart";
import { ChartTooltip, ChartTooltipContent, type TooltipExtra, type TooltipRoundness } from "./tooltip";

// Constants
const DEFAULT_BAR_RADIUS = 4;
const MAX_BAR_SIZE = 24;
const BAR_GROW_DURATION = 0.5; // per-bar grow-in length, in seconds
const BAR_STAGGER = 0.05; // delay between consecutive bars, in seconds
const REVEAL_EASE: [number, number, number, number] = [0, 0.7, 0.5, 1]; // grow-in easing
const DIMMED = 0.4;

type BarVariant = "default" | "hatched";

/**
 * Order in which bars grow into view. Recharts' own bar animation is permanently
 * disabled — every bar instead grows from its baseline, and this controls the
 * stagger sequence. `"none"` opts out entirely; it is also what a device with the
 * OS "reduce motion" preference falls back to automatically.
 */
type BarAnimationType = "none" | "left-to-right" | "right-to-left" | "center-out" | "edges-in";

// ─────────────────────────────────────────────────────────────────────────────
// Shared context
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Shared state for every part of the chart. Lifted into <EvilBarChart /> so that
 * <Bar />, <XAxis /> and friends can read it without prop drilling.
 */
type BarChartContextValue = {
  config: ChartConfig; // colors + labels for every series
  barRadius: number; // default corner radius each <Bar /> inherits
  animationType: BarAnimationType; // default grow-in order each <Bar /> inherits
  introStartedAt: number; // timestamp the chart mounted — anchors the one-shot grow-in
  dataLength: number; // number of rows currently rendered
  isMouseInChart: boolean; // whether the pointer is currently over the chart
};

const BarChartContext = createContext<BarChartContextValue | null>(null);

// Reads the chart context, throwing a helpful error when used outside <EvilBarChart />
function useBarChart() {
  const context = use(BarChartContext);

  if (!context) {
    throw new Error("Bar chart parts (<Bar />, <XAxis />, …) must be used within <EvilBarChart />");
  }

  return context;
}

// ─────────────────────────────────────────────────────────────────────────────
// Root container
// ─────────────────────────────────────────────────────────────────────────────

// Validates that every config key also exists on the data row type
type ValidateConfigKeys<TData, TConfig> = {
  [K in keyof TConfig]: K extends keyof TData ? ChartConfig[string] : never;
};

type EvilBarChartProps<TData extends Record<string, unknown>, TConfig extends Record<string, ChartConfig[string]>> = {
  config: TConfig & ValidateConfigKeys<TData, TConfig>; // series colors + labels
  data: TData[]; // rows rendered by the chart
  children: ReactNode; // composed parts — <Bar />, <XAxis />, <Tooltip />, …
  className?: string; // extra classes for the chart container
  chartProps?: ComponentProps<typeof RechartsBarChart>; // escape hatch for the raw Recharts chart
  barRadius?: number; // default corner radius for every <Bar />
  animationType?: BarAnimationType; // default grow-in order for every <Bar />
  barGap?: number; // gap between bars within the same category
  barCategoryGap?: number | string; // gap between categories of bars, in px or as a share of the band
};

/**
 * Root of the composible bar chart. Owns the data and the shared context.
 * Everything visual — axes, grid, tooltip and the bars themselves — is composed
 * as children, so a consumer renders exactly the parts they need.
 */
export function EvilBarChart<TData extends Record<string, unknown>, TConfig extends Record<string, ChartConfig[string]>>({
  config,
  data,
  children,
  className,
  chartProps,
  barRadius = DEFAULT_BAR_RADIUS,
  animationType = "left-to-right",
  barGap,
  barCategoryGap,
}: EvilBarChartProps<TData, TConfig>) {
  const chartId = useId().replace(/:/g, ""); // colon-free id keeps CSS/SVG selectors valid
  // Anchors the grow-in to a fixed moment so it plays exactly once — re-renders
  // and Recharts' bar remounts read elapsed time from here instead of replaying.
  // Lazy useState stamps the time once, on the initial render only.
  const [introStartedAt] = useState(() => Date.now());
  const [isMouseInChart, setIsMouseInChart] = useState(false);

  const contextValue = useMemo<BarChartContextValue>(
    () => ({ config, barRadius, animationType, introStartedAt, dataLength: data.length, isMouseInChart }),
    [config, barRadius, animationType, introStartedAt, data.length, isMouseInChart],
  );

  return (
    <BarChartContext value={contextValue}>
      <ChartContainer className={className} config={config}>
        <RechartsBarChart id={chartId} accessibilityLayer data={data} barGap={barGap} barCategoryGap={barCategoryGap} onMouseEnter={() => setIsMouseInChart(true)} onMouseLeave={() => setIsMouseInChart(false)} {...chartProps}>
          {children}
        </RechartsBarChart>
      </ChartContainer>
    </BarChartContext>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Composible parts
// ─────────────────────────────────────────────────────────────────────────────

type BarProps = {
  dataKey: string; // series key — must exist on the data and config
  variant?: BarVariant; // fill style for this bar only
  radius?: number; // corner radius — falls back to the chart default
  animationType?: BarAnimationType; // grow-in order — falls back to the chart default
  enableHoverHighlight?: boolean; // dims this bar while another bar is hovered
  bufferBar?: boolean; // renders the last data point as a hatched "buffer" bar
  barProps?: Omit<ComponentProps<typeof RechartsBar>, "dataKey" | "ref">; // escape hatch for raw Recharts Bar props
};

/**
 * A single bar series. Each <Bar /> is fully self-contained: it generates its
 * own gradient/pattern definitions under a unique id, so any number of bars —
 * each with its own variant and radius — can live in one chart without style
 * collisions.
 */
function Bar({ dataKey, variant = "default", radius, animationType, enableHoverHighlight = false, bufferBar = false, barProps }: BarProps) {
  const { config, barRadius: defaultRadius, animationType: defaultAnimation, introStartedAt, dataLength, isMouseInChart } = useBarChart();
  const id = useId().replace(/:/g, ""); // unique id scopes this bar's style defs
  // Devices set to "reduce motion" skip the grow-in animation entirely
  const shouldReduceMotion = useReducedMotion();

  const resolvedRadius = radius ?? defaultRadius;

  // The grow-in is a per-frame animation — heavier than a static chart — so
  // `"none"` and the OS reduce-motion preference both opt out of it.
  const revealType: BarAnimationType = shouldReduceMotion ? "none" : (animationType ?? defaultAnimation);

  const customBarProps = { id, dataKey, variant, barRadius: resolvedRadius, bufferBar, enableHoverHighlight, isMouseInChart, introStartedAt, dataLength };

  return (
    <>
      <RechartsBar
        dataKey={dataKey}
        fill={`url(#${id}-colors-${dataKey})`}
        radius={resolvedRadius}
        maxBarSize={MAX_BAR_SIZE}
        // Recharts' built-in bar animation is permanently disabled — every bar
        // instead grows in from its baseline via the staggered motion.dev shape.
        isAnimationActive={false}
        shape={(props: unknown) => <CustomBar {...(props as BarShapeProps)} {...customBarProps} animationType={revealType} />}
        activeBar={(props: unknown) => (
          // The active (hovered) bar must never re-run the grow-in animation
          <CustomBar {...(props as BarShapeProps)} {...customBarProps} isActive animationType="none" />
        )}
        {...barProps}
      />
      <defs>
        <ColorGradient id={id} dataKey={dataKey} config={config} />
        {variant === "hatched" && <HatchedPattern id={id} dataKey={dataKey} />}
        {bufferBar && <BufferHatchedPattern id={id} dataKey={dataKey} />}
      </defs>
    </>
  );
}

type XAxisProps = ComponentProps<typeof RechartsXAxis>;

/**
 * The category axis. Ships with the chart's flat default styling and forwards
 * every Recharts XAxis prop, so `dataKey`, `tickFormatter`, etc. are passed
 * straight through.
 */
function XAxis({ tickLine = false, axisLine = false, tickMargin = 8, minTickGap = 8, type = "category", ...props }: XAxisProps) {
  return <RechartsXAxis tickLine={tickLine} axisLine={axisLine} tickMargin={tickMargin} minTickGap={minTickGap} type={type} {...props} />;
}

type YAxisProps = ComponentProps<typeof RechartsYAxis>;

/** The value axis. Forwards every Recharts YAxis prop. */
function YAxis({ tickLine = false, axisLine = false, tickMargin = 8, minTickGap = 8, width = "auto", type = "number", ...props }: YAxisProps) {
  return <RechartsYAxis tickLine={tickLine} axisLine={axisLine} tickMargin={tickMargin} minTickGap={minTickGap} width={width} type={type} {...props} />;
}

type GridProps = ComponentProps<typeof CartesianGrid>;

/**
 * The background grid lines. Defaults to dashed lines aligned to the value
 * axis, and forwards every Recharts CartesianGrid prop for full control.
 */
function Grid({ strokeDasharray = "3 3", vertical = false, horizontal = true, ...props }: GridProps) {
  return <CartesianGrid strokeDasharray={strokeDasharray} vertical={vertical} horizontal={horizontal} {...props} />;
}

type TooltipProps = {
  roundness?: TooltipRoundness; // border-radius of the tooltip
  defaultIndex?: number; // data index shown by default with no hover
  formatLabel?: (label: string) => ReactNode; // the category under the pointer, in words
  formatValue?: (value: number, key: string) => ReactNode;
  extra?: TooltipExtra[]; // rows read from the datum that are not drawn as a series
};

/** The hover tooltip. No cursor band: the bar under the pointer is the mark. */
function Tooltip({ roundness, defaultIndex, formatLabel, formatValue, extra }: TooltipProps) {
  return <ChartTooltip cursor={false} defaultIndex={defaultIndex} content={<ChartTooltipContent roundness={roundness} formatLabel={formatLabel} formatValue={formatValue} extra={extra} />} />;
}

// ─────────────────────────────────────────────────────────────────────────────
// Custom bar shape
// ─────────────────────────────────────────────────────────────────────────────

// Raw geometry Recharts hands to a custom bar shape
type BarShapeProps = {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  index?: number;
};

// Per-series config the <Bar /> threads into every CustomBar render
type CustomBarProps = {
  id: string;
  dataKey: string;
  variant: BarVariant;
  barRadius: number;
  bufferBar?: boolean;
  enableHoverHighlight?: boolean;
  isMouseInChart?: boolean;
  animationType?: BarAnimationType;
  introStartedAt?: number;
  isActive?: boolean;
  dataLength?: number;
} & BarShapeProps;

/**
 * Custom bar shape. Renders the visible bar painted by the owning <Bar />'s
 * variant pattern, with an invisible rectangle behind it to keep the bar
 * hoverable.
 */
const CustomBar = (props: CustomBarProps) => {
  const { x = 0, y = 0, width = 0, height = 0, id, dataKey, variant, barRadius, bufferBar, enableHoverHighlight, isMouseInChart, animationType = "none", introStartedAt = 0, isActive, dataLength = 0 } = props;

  const index = typeof props.index === "number" ? props.index : -1;
  const isLastBar = bufferBar && dataLength > 0 && index === dataLength - 1;
  const grow = getBarGrowAnimation(animationType, index, dataLength, introStartedAt);

  const fill = isLastBar ? `url(#${id}-buffer-hatched-${dataKey})` : getVariantFill(variant, id, dataKey);
  const fillOpacity = getBarOpacity({ enableHoverHighlight, isMouseInChart, isActive });

  // Round the data end only; the bar stands square on the baseline
  const radius: RectRadius = [barRadius, barRadius, 0, 0];

  // The visible, painted bar
  const visibleBar = (
    <Rectangle
      x={isLastBar ? x + 0.5 : x}
      y={isLastBar ? y + 0.5 : y}
      width={isLastBar ? Math.max(0, width - 1) : width}
      opacity={fillOpacity}
      height={Math.max(0, isLastBar ? height - 0.5 : height)}
      radius={radius}
      fill={fill}
      stroke={isLastBar ? `url(#${id}-colors-${dataKey})` : undefined}
      strokeWidth={isLastBar ? 1 : undefined}
    />
  );

  return (
    <g style={enableHoverHighlight ? { cursor: "default" } : undefined}>
      {/* Invisible rect keeps the bar hoverable */}
      <Rectangle x={x} y={y} width={width} height={height} fill="transparent" />
      {/* The painted bar grows in from its baseline; the hit rect above stays put */}
      {grow ? (
        <motion.g initial={grow.initial} animate={grow.animate} transition={grow.transition} style={grow.style}>
          {visibleBar}
        </motion.g>
      ) : (
        visibleBar
      )}
    </g>
  );
};

/**
 * Builds the motion.dev grow-in animation for a single bar, or returns `null`
 * when the bar should render statically (`"none"`, reduced motion, an unknown
 * index, or — crucially — once the bar has already finished growing).
 *
 * Every bar grows from its baseline — `scaleY` from the bottom — and
 * `animationType` decides the stagger order, so the chart fills in one bar at a
 * time.
 *
 * The intro is anchored to `introStartedAt` (stamped once when the chart
 * mounts) rather than to component mount. Recharts remounts every bar whenever
 * the chart re-renders — e.g. on hover-highlight — so a mount-based animation
 * would replay endlessly. Reading elapsed time instead makes it a true
 * one-shot: a bar past its window renders static, and a bar caught mid-grow
 * resumes from the progress it should already be at.
 */
const getBarGrowAnimation = (animationType: BarAnimationType, index: number, dataLength: number, introStartedAt: number) => {
  if (animationType === "none" || index < 0 || dataLength <= 0) return null;

  const lastIndex = dataLength - 1;
  const center = lastIndex / 2;

  // How many bars this one waits behind before it starts growing
  let step: number;
  switch (animationType) {
    case "right-to-left":
      step = lastIndex - index;
      break;
    case "center-out":
      step = Math.abs(index - center);
      break;
    case "edges-in":
      step = center - Math.abs(index - center);
      break;
    default: // left-to-right
      step = index;
  }

  // Keep the whole stagger under about a second, however many bars there are
  const stagger = Math.min(BAR_STAGGER, 0.6 / Math.max(1, lastIndex));
  const startMs = step * stagger * 1000;
  const durationMs = BAR_GROW_DURATION * 1000;
  const endMs = startMs + durationMs;
  const elapsed = Date.now() - introStartedAt;

  // Already finished — render static so re-renders/remounts can't replay it
  if (elapsed >= endMs) return null;

  // Resume from wherever this bar should already be: 0 before it starts,
  // partway through if a remount caught it mid-grow.
  const from = elapsed <= startMs ? 0 : (elapsed - startMs) / durationMs;
  const transition = {
    duration: (endMs - Math.max(elapsed, startMs)) / 1000,
    ease: REVEAL_EASE,
    delay: Math.max(0, startMs - elapsed) / 1000,
  };

  return { initial: { scaleY: from }, animate: { scaleY: 1 }, transition, style: { originY: 1 } };
};

// ─────────────────────────────────────────────────────────────────────────────
// Fill helpers
// ─────────────────────────────────────────────────────────────────────────────

// Resolves the SVG paint reference for a bar's fill based on its variant
const getVariantFill = (variant: BarVariant, id: string, dataKey: string): string => (variant === "hatched" ? `url(#${id}-hatched-${dataKey})` : `url(#${id}-colors-${dataKey})`);

// Computes bar opacity from the hover-highlight state: while hovering, the hovered bar stays full and the rest dim
const getBarOpacity = ({ enableHoverHighlight, isMouseInChart, isActive }: { enableHoverHighlight?: boolean; isMouseInChart?: boolean; isActive?: boolean }) => (enableHoverHighlight && isMouseInChart && !isActive ? DIMMED : 1);

// ─────────────────────────────────────────────────────────────────────────────
// Style definitions — one set per <Bar />, scoped to its unique id
// ─────────────────────────────────────────────────────────────────────────────

type StyleProps = {
  id: string; // unique id of the owning <Bar />
  dataKey: string; // series key the colors belong to
};

/**
 * Vertical top-to-bottom color gradient for a series. Always rendered — every
 * fill variant and the buffer-bar stroke paint from this single gradient.
 */
const ColorGradient = ({ id, dataKey, config }: StyleProps & { config: ChartConfig }) => {
  const colorsCount = getColorsCount(config[dataKey] ?? {});

  return (
    <linearGradient id={`${id}-colors-${dataKey}`} x1="0" y1="0" x2="0" y2="1">
      {colorsCount === 1 ? (
        <>
          <stop offset="0%" stopColor={`var(--color-${dataKey}-0)`} />
          <stop offset="100%" stopColor={`var(--color-${dataKey}-0)`} />
        </>
      ) : (
        Array.from({ length: colorsCount }, (_, index) => {
          const offset = `${(index / (colorsCount - 1)) * 100}%`;
          return <stop key={offset} offset={offset} stopColor={`var(--color-${dataKey}-${index}, var(--color-${dataKey}-0))`} />;
        })
      )}
    </linearGradient>
  );
};

/** Diagonal hatched-stripe fill, masked from the series color gradient. */
const HatchedPattern = ({ id, dataKey }: StyleProps) => {
  return (
    <>
      <pattern id={`${id}-hatched-mask-pattern`} x="0" y="0" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
        <rect width="5" height="5" fill="white" fillOpacity={0.3} />
        <rect width="1.5" height="5" fill="white" fillOpacity={1} />
      </pattern>
      <mask id={`${id}-hatched-mask-${dataKey}`}>
        <rect width="100%" height="100%" fill={`url(#${id}-hatched-mask-pattern)`} />
      </mask>
      <pattern id={`${id}-hatched-${dataKey}`} patternUnits="userSpaceOnUse" width="100%" height="100%">
        <rect width="100%" height="100%" fill={`url(#${id}-colors-${dataKey})`} mask={`url(#${id}-hatched-mask-${dataKey})`} />
      </pattern>
    </>
  );
};

/** Hatched diagonal lines with no background fill, used for the buffer bar. */
const BufferHatchedPattern = ({ id, dataKey }: StyleProps) => {
  return (
    <>
      <pattern id={`${id}-buffer-hatched-mask-pattern`} x="0" y="0" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
        <rect width="5" height="5" fill="black" fillOpacity={0} />
        <rect width="1" height="5" fill="white" fillOpacity={1} />
      </pattern>
      <mask id={`${id}-buffer-hatched-mask-${dataKey}`}>
        <rect width="100%" height="100%" fill={`url(#${id}-buffer-hatched-mask-pattern)`} />
      </mask>
      <pattern id={`${id}-buffer-hatched-${dataKey}`} patternUnits="userSpaceOnUse" width="100%" height="100%">
        <rect width="100%" height="100%" fill={`url(#${id}-colors-${dataKey})`} mask={`url(#${id}-buffer-hatched-mask-${dataKey})`} />
      </pattern>
    </>
  );
};

// Compound API: every part hangs off the root as a static member, so a consumer
// writes <EvilBarChart.Bar/>, <EvilBarChart.Tooltip/>, … from a single import.
EvilBarChart.Bar = Bar;
EvilBarChart.XAxis = XAxis;
EvilBarChart.YAxis = YAxis;
EvilBarChart.Grid = Grid;
EvilBarChart.Tooltip = Tooltip;
