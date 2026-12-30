// The port's inlines in Pandoc's JSON, for the comparison.
const attr = (c = []) => ["", c, []];
export function pandoc(x) {
  const c = Array.isArray(x.c) && x.t !== "Note" ? x.c.map(pandoc) : x.c;
  switch (x.t) {
    case "Str":
      return x;
    case "Space":
    case "SoftBreak":
    case "LineBreak":
      return { t: x.t };
    case "SingleQuoted":
    case "DoubleQuoted":
      return {
        t: "Quoted",
        c: [{ t: x.t === "SingleQuoted" ? "SingleQuote" : "DoubleQuote" }, c],
      };
    case "Mark":
    case "Span":
      return { t: "Span", c: [attr(x.t === "Mark" ? ["mark"] : []), c] };
    case "Code":
      return { t: "Code", c: [attr(), c] };
    case "Math":
      return { t: "Math", c: [{ t: "InlineMath" }, c] };
    case "RawInline":
      return { t: "RawInline", c: ["x", c] };
    case "Link":
    case "Image":
      return { t: x.t, c: [attr(x.wiki ? ["wikilink"] : []), c, [x.url, ""]] };
    case "Cite":
      return { t: "Cite", c: [[], [{ t: "Str", c: x.raw }]] };
    case "Note":
      return {
        t: "Note",
        c: x.c.map((b) =>
          b.inlines ? { t: b.t, c: b.inlines.map(pandoc) } : { t: b.t },
        ),
      };
    default:
      return { t: x.t, c };
  }
}
