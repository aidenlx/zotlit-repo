// Which written citations official Pandoc 3.15 reads as a citation of the same range.
import { P, W } from "./placement-more-cases.mjs";
import { truth } from "./truth.mjs";

/** For each case, the indexes in `written` that Pandoc confirms. */
export async function confirmed(cases) {
  const read = await truth(cases.map(({ note }) => note));
  return cases.map(({ kind, container, note, written }, i) => {
    const { groups, placed, error } = read[i];
    if (error || placed === false)
      throw new Error(`Pandoc gives no positions for ${kind} in ${container}`);
    const unwritten = groups.find(
      ({ items }) =>
        (items[0].id === W || items[0].id === P) &&
        !written.some(
          ({ start, end }) => items[0].at >= start && items[0].at < end,
        ),
    );
    // Obsidian shows the text of a link as the link, so a citation that Pandoc reads there is not expected.
    if (unwritten && !kind.startsWith("link-text-"))
      throw new Error(
        `Pandoc reads a citation that ${kind} in ${container} does not mark`,
      );
    return written.flatMap(({ start, end }, index) => {
      const source = note.slice(start, end);
      const within = ({ at }) => at >= start && at < end;
      const group = groups.find(({ items }) => within(items[0]));
      if (!group) return [];
      const read = JSON.stringify(group.items);
      const whole =
        group.items.every(within) &&
        (source.match(/\d{3}|\b(?:see|also)/g) ?? []).every((word) =>
          read.includes(word),
        );
      if (!whole)
        throw new Error(
          `Pandoc reads another range for ${source} of ${kind} in ${container}`,
        );
      return [index];
    });
  });
}
