// @vitest-environment happy-dom
import type { PresentedCitation } from "#obsidian/citation-text/present.ts";
import { describe, expect, it } from "vitest";

import {
  citationOfRun,
  wikilinkCitation,
} from "@zotlit/plugin-kernel/wikilink-citation.ts";
import type {
  RunMember,
  WikilinkCitation,
} from "@zotlit/plugin-kernel/wikilink-citation.ts";

import { renderCitationRuns, sectionCitationRuns } from "./render.ts";

import { presented, rendered } from "#__fixtures__/citation-text.ts";
import { recordInlineRenders } from "#__fixtures__/citation-text/rendering.ts";
import {
  internalLink,
  section,
} from "#__fixtures__/wikilink-reading/internal-link.ts";
import { citationElement } from "#obsidian/citation-text/present.ts";

const renderWikilinkCitations = (
  root: HTMLElement,
  citations: (linktext: string) => WikilinkCitation | null,
  format: (
    run: readonly RunMember<HTMLAnchorElement>[],
  ) => PresentedCitation | null,
): number => renderCitationRuns(sectionCitationRuns(root, citations), format);

const citationOf = (linktext: string): WikilinkCitation | null =>
  wikilinkCitation(linktext, {
    literatureNote: (linkpath) =>
      linkpath.startsWith("literatures/")
        ? {
            path: `${linkpath}.md`,
            indexedKey: "1/ITEM",
            citationKey: linkpath.slice("literatures/".length),
          }
        : null,
    enabled: true,
  });

const display = (
  run: readonly RunMember<HTMLAnchorElement>[],
): PresentedCitation => {
  const only = run.length === 1 ? run[0]!.citation.item : null;
  const details = only?.details;
  return presented(
    only &&
      details?.mode === "normal" &&
      details.prefix === null &&
      details.locator === null &&
      details.suffix === null
      ? `@${only.citekey}`
      : citationOfRun(run).source,
  );
};

describe("renderWikilinkCitations", () => {
  it("leaves a link in a formatted citation as the citation shows it", () => {
    const formatted = citationElement(
      document,
      {
        text: {
          content: [
            {
              t: "Link",
              c: [
                ["", ["wikilink"], []],
                [{ t: "Str", c: "literatures/doe" }],
                ["literatures/doe", ""],
              ],
            },
          ],
          citations: [],
        },
        serials: [],
      },
      { links: { isUnresolved: () => false } },
    );
    const root = section(internalLink("literatures/doe"));
    root.append(formatted);

    expect(renderWikilinkCitations(root, citationOf, display)).toBe(1);
    expect(formatted.querySelector("a.internal-link")).not.toBeNull();
  });

  it("replaces the breadcrumb a Citation Fragment renders as", () => {
    const root = section(
      `<p>${internalLink("literatures/wang2020#cite:locator=7")}</p>`,
    );
    using renders = recordInlineRenders();
    expect(renderWikilinkCitations(root, citationOf, display)).toBe(1);
    expect(renders.in(root)).toEqual([rendered("[@wang2020, {p. 7}]").content]);
  });

  it("leaves an aliased link alone, since the alias is the chosen display", () => {
    const root = section(
      `<p>${internalLink("literatures/wang2020", "Wang et al. (2020)")}</p>`,
    );

    const anchor = root.querySelector("a");
    const original = anchor?.firstChild;
    expect(renderWikilinkCitations(root, citationOf, display)).toBe(0);
    expect(root.querySelector("a")).toBe(anchor);
    expect(anchor?.firstChild).toBe(original);
  });

  it("is idempotent, since a replaced anchor no longer shows its own target", () => {
    const root = section(`<p>${internalLink("literatures/wang2020")}</p>`);
    using renders = recordInlineRenders();
    renderWikilinkCitations(root, citationOf, display);
    expect(renderWikilinkCitations(root, citationOf, display)).toBe(0);
    expect(renders.count).toBe(1);
  });
});

describe("renderWikilinkCitations over a Citation Run", () => {
  const grouped = (
    run: readonly RunMember<HTMLAnchorElement>[],
  ): PresentedCitation =>
    presented(
      `(${run.map(({ citation }) => citation.item.citekey).join("; ")})`,
    );

  it("collapses a semicolon-joined run into its first anchor", () => {
    const root = section(
      `<p>Both ${internalLink("literatures/a")}; ${internalLink("literatures/b")}.</p>`,
    );

    using renders = recordInlineRenders();
    expect(renderWikilinkCitations(root, citationOf, grouped)).toBe(1);
    expect(renders.in(root)).toEqual([rendered("(a; b)").content]);
    expect(root.querySelectorAll("a")).toHaveLength(1);
    expect(root.querySelector("a")?.getAttribute("data-href")).toBe(
      "literatures/a",
    );
  });

  it("keeps two Citations apart when anything but a semicolon separates them", () => {
    const root = section(
      `<p>${internalLink("literatures/a")}, then ${internalLink("literatures/b")}</p>`,
    );

    using renders = recordInlineRenders();
    expect(renderWikilinkCitations(root, citationOf, grouped)).toBe(2);
    expect(renders.in(root)).toEqual([
      rendered("(a)").content,
      rendered("(b)").content,
    ]);
  });

  it("ends a run at a link that names no Literature Note", () => {
    const root = section(
      `<p>${internalLink("literatures/a")}; ${internalLink("notes/plain")}; ${internalLink("literatures/b")}</p>`,
    );

    using renders = recordInlineRenders();
    expect(renderWikilinkCitations(root, citationOf, grouped)).toBe(2);
    expect(renders.in(root)).toEqual([
      rendered("(a)").content,
      rendered("(b)").content,
    ]);
  });
});
