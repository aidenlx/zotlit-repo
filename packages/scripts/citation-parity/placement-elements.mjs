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

// The word that names each block of a note.
const blocks = ({ text }) =>
  text.match(/q(?:before|after|textual|between|around|prefix|equal|note)\b/g) ??
  [];

/** Pairs the elements of a note with those of its labelled copy, and joins the surfaces that gave the same element. */
function elementsOf(title, recorded, copy) {
  const merged = new Map();
  for (const [surface, all] of Object.entries(recorded)) {
    const plain = own(surface, all);
    const labelled = own(surface, copy[surface]);
    const name = `${title} on ${surface}`;
    if (
      plain.length !== labelled.length ||
      plain.some(
        (element, at) => blocks(element).join() !== blocks(labelled[at]).join(),
      )
    )
      throw new Error(`The two renders of ${name} differ in their elements`);
    plain.forEach(({ html, text, parents, section }, at) => {
      const expected = labelled[at].text;
      if (!text.includes("@")) {
        if (/ZZ\d+ZZ/.test(expected))
          throw new Error(`A label stands for no citation: ${name}`);
        return;
      }
      const element = { html: stable(html), parents, section, expected };
      const key = JSON.stringify(element);
      const known = merged.get(key);
      if (known) known.surfaces.push(surface);
      else merged.set(key, { surfaces: [surface], ...element });
    });
  }
  return [...merged.values()];
}

/** The `PlacementCorpus` of `packages/citations/src/__fixtures__/placement/corpus.ts`. */
export const corpusOf = ({ cases, cited, found, obsidian }) => ({
  obsidian,
  cases: cases.map(({ kind, container, note, written }, i) => ({
    kind,
    container,
    note,
    citations: cited[i].map((id) => ({ id, ...written[id] })),
    elements: elementsOf(
      `${kind} in ${container}`,
      found[`note-${i}`],
      found[`label-${i}`],
    ),
  })),
});

export function packed(corpus) {
  const json = Buffer.from(JSON.stringify(corpus));
  return brotliCompressSync(json, {
    params: {
      [constants.BROTLI_PARAM_SIZE_HINT]: json.length,
      [constants.BROTLI_PARAM_LGWIN]: 24,
    },
  });
}
