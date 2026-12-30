// Compares the groups of a candidate with those of Pandoc.
import { isDeepStrictEqual } from "node:util";

import { canon, squash } from "./ast.mjs";
import { locators, truth } from "./truth.mjs";

const text = (inlines) => squash(canon(inlines, true));

export async function compare(candidate, all) {
  const mapped = all.map((i) => ({ text: i.pandoc ?? i.note, base: 0 }));
  const truths = await truth(mapped.map((m) => m.text));
  const got = await candidate.scan(
    candidate.input === "note"
      ? all.map((i) => i.note)
      : mapped.map((m) => m.text),
  );
  const results = [];
  const wanted = [];
  for (let i = 0; i < all.length; i++) {
    const t = truths[i].groups ?? [];
    const diffs = truths[i].error
      ? []
      : diff(t, got[i], { source: mapped[i].text, wanted });
    results.push({ ...all[i], truth: t, diffs });
  }
  // The locator of the truth, and that of the candidate: its own, or the one that Pandoc reads from its suffix.
  const read1 = await locators(wanted.map((w) => w.truth.suffix));
  const read2 = await locators(wanted.map((w) => w.got.suffix?.inlines ?? []));
  wanted.forEach((w, i) => {
    const mine =
      w.got.locator !== undefined
        ? w.got.locator
        : w.got.suffix?.inlines
          ? read2[i]
          : undefined;
    if (mine === undefined) return;
    const a = key(read1[i], mine),
      b = key(mine, mine);
    if (a !== b) w.diffs.push({ field: "locator", truth: a, got: b });
  });
  return results;
}

// The truth of a locator went through citeproc's rendering, which sets its own blanks after a comma, quotes and dashes.
const plain = (s) =>
  s
    .replaceAll(/<\/?span>|[\s ]|["'“”‘’]/g, "")
    .replaceAll("–", "-")
    .replaceAll(/,,+/g, ",")
    .replaceAll(".,", ".");
const key = (l, like) =>
  l
    ? [
        l.label,
        plain(l.value),
        ...(like && "rest" in like ? [plain(l.rest)] : []),
      ].join("|")
    : "none";
function diff(t, got, { source, wanted }) {
  const diffs = [];
  const add = (field, truth, mine) => diffs.push({ field, truth, got: mine });
  const show = (g) =>
    g
      ? `${g.raw ?? source.slice(g.start, g.end)} {${g.items.map((x) => x.id).join(" ")}}`
      : null;
  const left = [...got];
  for (const g of t) {
    const at = g.items[0].at;
    let i =
      at === null
        ? left.findIndex((x) => x.items[0].id === g.items[0].id)
        : left.findIndex((x) => (x.items[0].start ?? -1) === at);
    if (
      i < 0 &&
      at !== null &&
      left.every((x) => x.items[0].start === undefined)
    )
      i = left.findIndex(
        (x) => x.start <= at && at < x.end && x.items[0].id === g.items[0].id,
      );
    if (i < 0) {
      add("missing", show(g), null);
      continue;
    }
    const [mine] = left.splice(i, 1);
    const ids = (x) => x.items.map((c) => c.id).join(" ");
    if (ids(g) !== ids(mine)) {
      add("keys", show(g), show(mine));
      continue;
    }
    const modes = (x) => x.items.map((c) => c.mode).join(" ");
    if (modes(g) !== modes(mine)) add("mode", modes(g), modes(mine));
    if (mine.start >= 0) {
      const raw = source.slice(mine.start, mine.end);
      const truthRaw = g.raw.replaceAll(" ", "");
      // `>` at the start of a line is a marker in a quote, and text elsewhere.
      if (
        spanText(raw, g) !== truthRaw &&
        spanText(raw.replaceAll(/\n[ \t]*(>[ \t]?)+/g, "\n"), g) !== truthRaw
      )
        add("span", g.raw, source.slice(mine.start, mine.end));
    }
    if (mine.alone === false) {
      add("prefix", show(g), `not one citation when alone: ${mine.source}`);
      continue;
    }
    g.items.forEach((x, j) => {
      const y = mine.items[j];
      if (!isDeepStrictEqual(x.citation, y.citation))
        for (const key of Object.keys(x.citation))
          if (!isDeepStrictEqual(x.citation[key], y.citation[key]))
            add(key, x.citation[key], y.citation[key]);
      for (const side of ["prefix", "suffix"]) {
        const v = y[side];
        if (v === undefined) continue;
        const [a, b] =
          v === null
            ? [text(x[side]), ""]
            : v.inlines
              ? [text(x[side]), text(v.inlines)]
              : [squash(canon(x[side], false)), squash(v.text)];
        if (a !== b) add(side, a, b);
      }
      wanted.push({ truth: x, got: y, diffs });
    });
  }
  for (const g of left) add("extra", null, show(g));
  return diffs;
}

// Pandoc keeps the source text of a group as the text of the Cite: `@key ` and the bracket for an author in the text. Quote markers of
// the lines inside a group are not in that text, and a line of a table cell or a list is cut, so all spaces go.
function spanText(raw, g) {
  let s = raw;
  if (g.items[0].mode !== "normal" && !s.startsWith("["))
    s = s.replace(/^-?@(\{(?:[^{}]|\{[^}]*\})*\}|)/, (m, b) =>
      b ? `@${b.slice(1, -1)}` : "@",
    );
  return squash(s).replaceAll(" ", "");
}
