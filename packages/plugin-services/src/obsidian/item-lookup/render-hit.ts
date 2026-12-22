import type { RowMatches } from "#core/item-lookup/row-matches.ts";
import type {} from "#core/item-lookup/settings.ts";
import type { PluginSettings } from "#obsidian/settings/service.ts";
import { cx } from "class-variance-authority";

import {
  SNIPPET_BUDGET,
  appendSegments,
} from "@zotlit/obsidian-kit/match-snippet.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { itemSummary } from "@zotlit/plugin-kernel/item-summary.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { SearchHit } from "./service.ts";

import { rowMatches } from "#core/item-lookup/row-matches.ts";
import { libraryLabel } from "#core/library-scope/label.ts";

const TITLE_MAX_CHARS_VAR = "--zt-citation-title-max-chars";

const TITLE_MAX_CHARS_FALLBACK = SNIPPET_BUDGET;

const CITEKEY_CHIP_CLASS = cx(
  "zt:max-w-full zt:truncate zt:rounded-sm zt:bg-muted zt:px-1.5 zt:py-0.5 zt:font-mono zt:text-xs zt:leading-tight zt:font-normal zt:text-muted-foreground",
);

export const FLAIR_ROW_CLASS = cx("zt:@container");
const OFFSCREEN_ROW_CLASSES = cx(
  "zt:[content-visibility:auto] zt:[contain-intrinsic-size:auto_2.75rem]",
).split(" ");

export function appendInlineFlair(
  parent: HTMLElement,
  label: string,
  cls = "",
): void {
  parent.createSpan({
    cls: cx(
      "zt-suggestion-flair-inline zt:@lg:hidden zt:inline zt:whitespace-nowrap zt:rounded-sm zt:bg-muted zt:px-1.5 zt:py-0.5 zt:text-xs zt:text-faint",
      cls,
    ),
    attr: { "data-hit-flair": "inline" },
    text: label,
  });
}

export function appendTrailingFlair(el: HTMLElement, label: string): void {
  el.createDiv({
    cls: cx(
      "zt-suggestion-flair zt:hidden zt:@lg:flex zt:shrink-0 zt:self-center zt:ps-3 zt:pe-1 zt:text-muted-foreground zt:opacity-(--icon-opacity)",
    ),
  }).createSpan({
    cls: cx(
      "zt-suggestion-flair-text zt:block zt:truncate zt:text-xs zt:leading-tight zt:max-w-[calc(var(--zt-citation-library-max-chars)*1ch)]",
    ),
    attr: { "data-hit-flair": "trailing" },
    text: label,
  });
}

// oxlint-disable-next-line max-params -- settings and bridge are separate injected dependencies.
export function renderSuggestion(
  settings: Pick<PluginSettings["Service"], "current">,
  bridge: Pick<EffectBridge, "runSync">,
  hit: SearchHit,
  el: HTMLElement,
): void {
  el.empty();

  el.classList.add("zt-citations", "mod-complex", ...OFFSCREEN_ROW_CLASSES);

  const contentEl = el.createDiv({
    cls: cx("suggestion-content zt:min-w-0 zt:gap-0.5"),
  });
  const titleEl = contentEl.createDiv({
    cls: cx(
      "suggestion-title zt:flex zt:flex-wrap zt:items-baseline zt:gap-x-2 zt:gap-y-1 zt:text-sm zt:leading-tight zt:font-medium",
    ),
  });
  const citationKey =
    "citationKey" in hit.item.fields ? hit.item.fields.citationKey : null;
  const summary = itemSummary(hit.item, hit.item.fields);
  const textEl = titleEl.createSpan({
    cls: cx(
      "zt:min-w-0 zt:truncate zt:max-w-[calc(var(--zt-citation-title-max-chars)*1ch)]",
    ),
  });
  const chip =
    showsCitekey(settings, bridge) && citationKey ? citationKey : null;
  const budget = readTitleMaxChars(textEl);
  const found = rowMatches(
    {
      title: summary.title,
      authorYear: summary.subtitle,
      publication: hit.item.venue ?? "",
      citationKey: chip,
    },
    hit,
    budget,
  );
  appendSegments(textEl, found.title);

  if (chip) {
    appendSegments(
      titleEl.createSpan({ cls: CITEKEY_CHIP_CLASS }),
      found.citationKey,
    );
  }

  const library =
    hit.library && hit.library.selector.type !== "personal"
      ? libraryLabel(hit.library)
      : null;
  const flairs = [
    ...(hit.cited ? [m.citation_suggester_cited_in_note()] : []),
    ...(library ? [library] : []),
  ];
  appendMeta(contentEl, {
    subtitle: summary.subtitle,
    item: hit.item,
    flairs,
    found,
  });
  if (found.unshown) appendUnshownMatch(contentEl, found.unshown);
  for (const match of el.querySelectorAll(".suggestion-highlight"))
    match.classList.add(cx("zt:text-accent-foreground"));
  for (const flair of flairs) appendTrailingFlair(el, flair);
}

const FIELD_LABELS = {
  shortTitle: m.citation_suggester_match_short_title,
  creators: m.citation_suggester_match_creators,
  venue: m.citation_suggester_match_publication,
  year: m.citation_suggester_match_year,
  citationKey: m.citation_suggester_match_citation_key,
} satisfies Record<NonNullable<RowMatches["unshown"]>["field"], () => string>;

function appendUnshownMatch(
  contentEl: HTMLElement,
  { field, snippet }: NonNullable<RowMatches["unshown"]>,
): void {
  const line = contentEl.createDiv({
    cls: cx(
      "zt:truncate zt:text-xs zt:leading-tight zt:text-muted-foreground zt:max-w-[calc(var(--zt-citation-title-max-chars)*1ch)]",
    ),
    attr: { "data-hit-part": "matched-field" },
  });
  line.append(`${FIELD_LABELS[field]()}: `);
  appendSegments(line, snippet);
}

function appendMeta(
  contentEl: HTMLElement,
  {
    subtitle,
    item,
    flairs,
    found,
  }: {
    subtitle: string;
    item: SearchHit["item"];
    flairs: readonly string[];
    found: RowMatches;
  },
): void {
  const { venue } = item;
  const { volume, issue, pages } = item.baseFields;

  if (!subtitle && !venue && !volume && !issue && !pages && flairs.length === 0)
    return;

  const metaEl = contentEl.createDiv({
    cls: cx("zt:text-xs zt:leading-tight zt:text-muted-foreground"),
    attr: { "data-hit-meta": "" },
  });
  let parts = 0;
  const separate = () => {
    if (parts > 0) metaEl.append(", ");
    parts += 1;
  };
  if (subtitle) {
    separate();
    appendSegments(
      metaEl.createSpan({ attr: { "data-hit-part": "author-year" } }),
      found.authorYear,
    );
  }
  if (venue) {
    separate();
    appendSegments(
      metaEl.createSpan({
        cls: cx("zt:italic"),
        attr: { "data-hit-part": "publication" },
      }),
      found.publication,
    );
  }
  if (volume || issue) {
    separate();
    const vi = metaEl.createSpan();
    if (volume)
      vi.createSpan({ attr: { "data-hit-part": "volume" }, text: volume });
    if (issue) {
      vi.append("(");
      vi.createSpan({ attr: { "data-hit-part": "issue" }, text: issue });
      vi.append(")");
    }
  }
  if (pages) {
    separate();
    metaEl.createSpan({ attr: { "data-hit-part": "pages" }, text: pages });
  }
  for (const flair of flairs) {
    appendInlineFlair(metaEl, flair, parts > 0 ? cx("zt:ms-1.5") : "");
    parts += 1;
  }
}

function oncePerAnswer<K extends object, A extends unknown[], V>(
  read: (key: K, ...rest: A) => V,
) {
  let held: { readonly key: K; readonly value: V } | null = null;
  return (key: K, ...rest: A): V => {
    if (held?.key === key) return held.value;
    const now = { key, value: read(key, ...rest) };
    held = now;
    queueMicrotask(() => {
      if (held === now) held = null;
    });
    return now.value;
  };
}

const showsCitekey = oncePerAnswer(
  (
    settings: Pick<PluginSettings["Service"], "current">,
    bridge: Pick<EffectBridge, "runSync">,
  ) => bridge.runSync(settings.current)["citation.show-citekey-in-suggester"],
);

const titleMaxCharsIn = oncePerAnswer((_doc: Document, el: HTMLElement) => {
  const raw = getComputedStyle(el).getPropertyValue(TITLE_MAX_CHARS_VAR).trim();
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : TITLE_MAX_CHARS_FALLBACK;
});

let lastTitleMaxChars = TITLE_MAX_CHARS_FALLBACK;

export function readTitleMaxChars(el: HTMLElement): number {
  if (typeof window === "undefined") return TITLE_MAX_CHARS_FALLBACK;
  if (el.isConnected) lastTitleMaxChars = titleMaxCharsIn(el.ownerDocument, el);
  return lastTitleMaxChars;
}
