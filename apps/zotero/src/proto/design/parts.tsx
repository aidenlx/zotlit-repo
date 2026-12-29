// PROTOTYPE. The small parts that the sections share.
import type { FluentMessageArgs } from "#lib/l10n.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import type { ComponentChildren } from "preact";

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

export const muted = "zt:text-muted-foreground";
/** Zotero 11 paints no ring on a native button or checkbox, so this gives them the one that its menus have. */
export const focusRing =
  "zt:focus-visible:outline-2 zt:focus-visible:outline-offset-1 zt:focus-visible:outline-ring";
/** Lines a note up with the text of the checkbox above it. */
export const underCheckbox = "zt:ms-5";
/** A label and its control, at the distance of Zotero's own rows. */
export const field = "zt:flex zt:flex-wrap zt:items-center zt:gap-x-0.5";
export const row = "zt:flex zt:flex-wrap zt:items-center zt:gap-2";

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
      class="zt:mb-8 zt:flex zt:max-w-[630px] zt:flex-col zt:items-start zt:gap-2"
    >
      <h2
        id={id}
        class="zt-heading zt:mb-1 zt:font-semibold"
        {...t(title as "zotlit-pane-obsidian-section")}
      />
      {children}
    </section>
  );
}

export function Button({
  label,
  onClick,
  autofocus,
  describedBy,
  id,
}: {
  label: FluentMessageId;
  onClick?: (() => void) | undefined;
  autofocus?: boolean;
  describedBy?: string;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      class={focusRing}
      data-focus={autofocus ? "" : undefined}
      aria-labelledby={describedBy && id ? `${id} ${describedBy}` : undefined}
      onClick={onClick}
      {...t(label as "zotlit-pane-sync-setup")}
    />
  );
}

const TONES = {
  warning: "zt:text-warning",
  error: "zt:text-destructive",
} as const;

/** A problem and its way out. The icon and the words carry the meaning, the color only helps. */
export function Notice({
  tone,
  children,
}: {
  tone: keyof typeof TONES;
  children: ComponentChildren;
}) {
  return (
    <div class="zt:flex zt:gap-2">
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        class={`zt:mt-px zt:size-4 zt:shrink-0 ${TONES[tone]}`}
      >
        {tone === "warning" ? (
          <path d="M8 2 1.8 13.2h12.4z" stroke-linejoin="round" />
        ) : (
          <circle cx="8" cy="8" r="6.2" />
        )}
        <path
          d={tone === "warning" ? "M8 6.2v3.3" : "M8 4.8v3.9"}
          stroke-linecap="round"
        />
        <path
          d={tone === "warning" ? "M8 11.3v.01" : "M8 11v.01"}
          stroke-linecap="round"
        />
      </svg>
      <div class="zt:flex zt:flex-col zt:gap-1">{children}</div>
    </div>
  );
}

/** Present before its text, so that a screen reader reads the text when it comes. */
export function Live({
  role,
  children,
}: {
  role: "status" | "alert";
  children: ComponentChildren;
}) {
  return (
    <div role={role} class="zt:contents">
      {children}
    </div>
  );
}
