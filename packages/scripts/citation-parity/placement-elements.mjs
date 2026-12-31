import { brotliCompressSync, constants } from "node:zlib";

// A Markdown view in reading mode also draws the widgets of its hidden editor, which have no section. Obsidian gives a section to the
// post-processors before or after it puts it in the view, as the timing falls, so the corpus takes each one out of the view.
const own = (surface, elements) =>
  surface === "reading" || surface === "embed"
    ? elements
        .filter(({ section }) => section !== null)
        .map((element) => ({ ...element, parents: [] }))
    : elements;

// Obsidian gives each footnote a random id in each render.
const stable = (html) =>
  html.replaceAll(/((?:fn|fnref)-[\d-]+)-[\da-f]{16}/g, "$1-0");

// The words that name the blocks of a note.
const blocks = (text) =>
  text.match(/q(?:before|after|textual|between|around|prefix|equal|note)\b/g) ??
  [];

/** Pairs the elements of a note with those of its labelled copy, and joins the surfaces that gave the same element. The result is null when
 * a render came too early or twice, so the two do not pair or a block is missing. */
function elementsOf(note, recorded, copy) {
  const merged = new Map();
  for (const [surface, all] of Object.entries(recorded)) {
    const plain = own(surface, all);
    const labelled = own(surface, copy[surface]);
    const seen = plain.map(({ text }) => blocks(text));
    if (
      plain.length !== labelled.length ||
      seen.some(
        (found, at) => found.join() !== blocks(labelled[at].text).join(),
      )
    )
      return null;
    // A widget does not hold the definition of its footnote.
    const wanted =
      surface === "editor"
        ? []
        : blocks(note).filter(
            (block) => surface !== "live" || block !== "qnote",
          );
    if (wanted.some((block) => !seen.flat().includes(block))) return null;
    for (const [at, element] of plain.entries()) {
      const { html, text, parents, section, range } = element;
      const expected = labelled[at].text;
      if (!text.includes("@")) {
        if (/ZZ\d+ZZ/.test(expected)) return null;
        continue;
      }
      const kept = { html: stable(html), parents, section, range, expected };
      const key = JSON.stringify(kept);
      const known = merged.get(key);
      if (known) known.surfaces.push(surface);
      else merged.set(key, { surfaces: [surface], ...kept });
    }
  }
  return [...merged.values()];
}

/** The elements of each case by its index, from `found`, which gives the recorded surfaces of a note by its name. A case that needs another
 * recording has none. */
export const pairedCases = (cases, found) =>
  new Map(
    cases.flatMap(({ note }, i) => {
      if (!found[`note-${i}`]) return [];
      const elements = elementsOf(
        note,
        found[`note-${i}`],
        found[`label-${i}`],
      );
      return elements === null ? [] : [[i, elements]];
    }),
  );

export function packed(corpus) {
  const json = Buffer.from(JSON.stringify(corpus));
  return brotliCompressSync(json, {
    params: {
      [constants.BROTLI_PARAM_SIZE_HINT]: json.length,
      [constants.BROTLI_PARAM_LGWIN]: 24,
    },
  });
}
