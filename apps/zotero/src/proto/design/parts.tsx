// PROTOTYPE. The small parts that the sections share.
import type { FluentMessageArgs } from "#lib/l10n.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import type { ComponentChildren } from "preact";
import { createContext } from "preact";
import { useContext } from "preact/hooks";

import type { IconName } from "./icons.tsx";
import { Icon } from "./icons.tsx";

/** The Fluent attributes of one element. Fluent owns its text, so give it no children. */
export function t<I extends FluentMessageId>(
  id: I,
  ...[args]: FluentMessageArgs<I>
) {
  return {
    "data-l10n-id": id,
    "data-l10n-args": args && JSON.stringify(args),
  };
}

export type Layout = "card" | "flat";
export const LayoutContext = createContext<Layout>("card");

export const muted = "zt:text-muted-foreground";
/** Zotero 11 paints no ring on a native button or checkbox, so this gives them the one that its menus have. */
export const focusRing =
  "zt:focus-visible:outline-2 zt:focus-visible:outline-offset-1 zt:focus-visible:outline-ring";
export const buttons = "zt:flex zt:flex-wrap zt:items-center zt:gap-2";

export function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: FluentMessageId;
  children: ComponentChildren;
}) {
  return (
    <section
      aria-labelledby={id}
      class="zt:mb-8 zt:flex zt:max-w-[630px] zt:flex-col zt:gap-2"
    >
      <h2
        id={id}
        class="zt-heading zt:font-semibold"
        {...t(title as "zotlit-pane-obsidian-section")}
      />
      {children}
    </section>
  );
}

/** The rows of a section. */
export function Group({ children }: { children: ComponentChildren }) {
  return (
    <div
      class={
        useContext(LayoutContext) === "card"
          ? "zt:divide-y zt:divide-border zt:overflow-clip zt:rounded-md zt:border zt:border-border zt:bg-card"
          : "zt:flex zt:flex-col zt:gap-4"
      }
    >
      {children}
    </div>
  );
}

const TINTS = {
  none: "",
  warning: "zt:bg-warning/10",
  error: "zt:bg-destructive/8",
} as const;

/** One row: its icon or checkbox, its text, and its control at the end. All text of a section has one left edge. */
export function Row({
  lead,
  trail,
  tint = "none",
  children,
  below,
  dense,
}: {
  lead?: ComponentChildren;
  trail?: ComponentChildren;
  tint?: keyof typeof TINTS;
  children: ComponentChildren;
  below?: ComponentChildren;
  dense?: boolean;
}) {
  const card = useContext(LayoutContext) === "card";
  return (
    <div
      class={`zt:grid zt:grid-cols-[20px_minmax(0,1fr)_auto] zt:gap-x-2.5 ${card ? `zt:px-3 ${dense ? "" : "zt:py-2.5"} ${TINTS[tint]}` : ""}`}
    >
      <div class="zt:col-start-1 zt:flex zt:h-6 zt:items-center zt:justify-center">
        {lead}
      </div>
      <div class="zt:min-w-0 zt:pt-0.75">{children}</div>
      <div class="zt:flex zt:min-h-6 zt:items-center">{trail}</div>
      {Boolean(below) && (
        <div class="zt:col-span-2 zt:col-start-2 zt:mt-2 zt:flex zt:min-w-0 zt:flex-col zt:gap-2">
          {below}
        </div>
      )}
    </div>
  );
}

/** The consequences of a state, each with its icon. */
export function Fact({
  icon,
  children,
}: {
  icon: IconName;
  children: ComponentChildren;
}) {
  return (
    <li class="zt:flex zt:gap-2">
      <Icon name={icon} class={`zt:mt-0.25 zt:size-3.5 ${muted}`} />
      {children}
    </li>
  );
}

export const facts = "zt:flex zt:flex-col zt:gap-1";

export type Tone = "ok" | "warning" | "error" | "busy" | "idle";

/** Each state has its own shape, so the color only helps. */
const TONES = {
  ok: ["success", "zt:text-success"],
  warning: ["warning", "zt:text-warning"],
  error: ["error", "zt:text-destructive"],
  busy: ["sync", "zt:text-muted-foreground zt:motion-safe:animate-spin"],
  idle: ["clock", "zt:text-muted-foreground"],
} as const satisfies Record<Tone, readonly [IconName, string]>;

export function ToneIcon({ tone }: { tone: Tone }) {
  const [name, look] = TONES[tone];
  return <Icon name={name} class={`zt:size-5 ${look}`} />;
}

export function StatusRow({
  tone,
  children,
  trail,
  below,
}: {
  tone: Tone;
  children: ComponentChildren;
  trail?: ComponentChildren;
  below?: ComponentChildren;
}) {
  return (
    <Row
      lead={<ToneIcon tone={tone} />}
      tint={tone === "warning" || tone === "error" ? tone : "none"}
      trail={trail}
      below={below}
    >
      <Live>{children}</Live>
    </Row>
  );
}

const FILLS = {
  ok: "zt:bg-meter",
  warning: "zt:bg-warning",
  error: "zt:bg-destructive",
  off: "zt:bg-muted-foreground",
} as const;

export function Meter({
  value,
  max,
  fill,
  labelledBy,
}: {
  value: number;
  max: number;
  fill: keyof typeof FILLS;
  labelledBy: string;
}) {
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-labelledby={labelledBy}
      class="zt:h-1.5 zt:overflow-clip zt:rounded-full zt:bg-track"
    >
      <div
        class={`zt:h-full zt:rounded-full ${FILLS[fill]}`}
        style={{ width: `${Math.min(value / max, 1) * 100}%` }}
      />
    </div>
  );
}

export function Button({
  label,
  onClick,
  autofocus,
  id,
}: {
  label: FluentMessageId;
  onClick?: (() => void) | undefined;
  autofocus?: boolean;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      class={`zt-button ${focusRing}`}
      data-focus={autofocus ? "" : undefined}
      onClick={onClick}
      {...t(label as "zotlit-pane-sync-setup")}
    />
  );
}

/** Present before its text, so that a screen reader reads the text when it comes. */
export function Live({ children }: { children: ComponentChildren }) {
  return (
    <div role="status" class="zt:contents">
      {children}
    </div>
  );
}
