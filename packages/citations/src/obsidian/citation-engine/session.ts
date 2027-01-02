import type { CitationGroup } from "#core/pandoc/citations.ts";
import type { Blocks } from "#worker/citation-engine/ast.ts";
import { Effect } from "effect";

import type { CitationWorkerClient } from "./worker-host.ts";

import { citationBlock } from "#core/pandoc/citations.ts";
import { citationJson, localizeLocator } from "#core/pandoc/locator.ts";

interface Note {
  readonly notePath: string;
  readonly items: string;
  readonly style: string | undefined;
  readonly locale: string | undefined;
}

interface Snapshot extends Note {
  readonly revision: number;
  readonly source: readonly string[];
  readonly rendered: Blocks;
}

function splice(before: readonly string[], after: readonly string[]) {
  const end = Math.min(before.length, after.length);
  let at = 0;
  while (at < end && before[at] === after[at]) at++;
  if (at === end && before.length === after.length) return null;
  let tail = 0;
  while (tail < end - at && before.at(-1 - tail) === after.at(-1 - tail))
    tail++;
  return {
    at,
    remove: before.length - at - tail,
    until: after.length - tail,
  };
}

export function makeNoteSession(worker: CitationWorkerClient) {
  let held: Snapshot | undefined;
  return Effect.fnUntraced(function* ({
    citations,
    ...note
  }: Note & { citations: readonly CitationGroup[] }) {
    const source = citations.map((group) => JSON.stringify(group));
    const blocksJson = (groups: readonly CitationGroup[]) =>
      citationJson(
        groups.map((group) => citationBlock(group)),
        note.style,
        note.locale,
      );
    const previous = held;
    held = undefined;
    let answer;
    let rendered: Blocks[number][] = [];
    if (
      previous &&
      previous.notePath === note.notePath &&
      previous.items === note.items &&
      previous.style === note.style &&
      previous.locale === note.locale
    ) {
      const edit = splice(previous.source, source);
      if (!edit) {
        held = previous;
        return previous.rendered;
      }
      const { at, remove, until } = edit;
      answer = yield* worker.EditSession({
        revision: previous.revision,
        at,
        remove,
        blocksJson: blocksJson(citations.slice(at, until)),
      });
      if (answer) {
        rendered = previous.rendered.slice(0, at);
        rendered.length = until;
        rendered = rendered.concat(previous.rendered.slice(at + remove));
      }
    }
    if (!answer) {
      answer = yield* worker.OpenSession({
        items: note.items,
        style: note.style,
        locale: note.locale,
        blocksJson: blocksJson(citations),
      });
    }
    const localize = localizeLocator(note.style, note.locale);
    for (const [position, inlines] of answer.changes) {
      const group = citations[position]!.map((item) => ({
        ...item,
        citationSuffix: item.citationSuffix.map(localize),
      }));
      rendered[position] = citationBlock(group, inlines);
    }
    held = { ...note, revision: answer.revision, source, rendered };
    return rendered;
  });
}
