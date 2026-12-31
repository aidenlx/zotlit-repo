import type { PlacementCase } from "./corpus.ts";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

const label = (id: number) => `ZZ${id}ZZ`;

/** The label of each scanned citation; one that no element shows as a citation in this range gets a text that no element expects. */
export function labelled(
  citations: PlacementCase["citations"],
  scanned: readonly { start: number; end: number }[],
): string[] {
  return scanned.map(({ start, end }) => {
    const known = citations.find((c) => c.start === start && c.end === end);
    return known ? label(known.id) : `<unexpected citation at ${start}>`;
  });
}

/** Gives each label the number of the first citation with the same source. */
export function labelSources(
  note: string,
  citations: PlacementCase["citations"],
): (text: string) => string {
  const first = new Map<string, number>();
  const ids = new Map(
    citations.map(({ id, start, end }) => {
      const source = note.slice(start, end);
      if (!first.has(source)) first.set(source, id);
      return [id, first.get(source)!];
    }),
  );
  return (text) =>
    text.replaceAll(/\d+(?=ZZ)/g, (id) => String(ids.get(+id)!));
}

/** The recorded element, in the ancestors that it had in Obsidian. */
export function elementOf(
  html: string,
  parents: readonly string[],
): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const el = holder.firstElementChild as HTMLElement;
  el.remove();
  parents.reduce<HTMLElement>((inner, parent) => {
    const [tag, ...classes] = parent.split(".");
    if (tag === "body") {
      document.body.append(inner);
      return document.body;
    }
    const outer = document.createElement(tag!);
    outer.classList.add(...classes);
    outer.append(inner);
    return outer;
  }, el);
  return el;
}

const oneSpace = (text: string) => text.replaceAll(/\s+/g, " ").trim();

/** What the element shows after the placement, and what it must show. `markup` holds each citation placed inside a link, code or math, whose text is not a citation. */
export function shown(
  el: HTMLElement,
  expected: string,
  same: (text: string) => string = (text) => text,
) {
  return {
    actual: {
      text: same(oneSpace(el.textContent)),
      markup: [...el.querySelectorAll(`.${themeHook.citation}`)]
        .filter((span) => span.parentElement!.closest("a, code, .math"))
        .map((span) => span.textContent),
    },
    expected: { text: same(oneSpace(expected)), markup: [] },
  };
}
