// Reads the citation groups out of a Pandoc JSON document, in document order.
const MODE = {
  NormalCitation: "normal",
  SuppressAuthor: "suppress-author",
  AuthorInText: "author-in-text",
};

/** One canonical string for a list of inlines. `rich` keeps the markup as tags; without it only the text stays. */
export function canon(inlines, rich = true) {
  let out = "";
  const wrap = (tag, ils) => (
    (out += rich ? `<${tag}>` : ""),
    go(ils),
    (out += rich ? `</${tag}>` : "")
  );
  const go = (ils) => {
    for (const i of ils) one(i);
  };
  const one = ({ t, c }) => {
    switch (t) {
      case "Str":
        out += c;
        break;
      case "Space":
      case "SoftBreak":
      case "LineBreak":
        if (!out.endsWith(" ")) out += " ";
        break;
      case "Emph":
        wrap("i", c);
        break;
      case "Strong":
        wrap("b", c);
        break;
      case "Underline":
        wrap("u", c);
        break;
      case "Strikeout":
        wrap("s", c);
        break;
      case "Superscript":
        wrap("sup", c);
        break;
      case "Subscript":
        wrap("sub", c);
        break;
      case "SmallCaps":
        wrap("sc", c);
        break;
      case "Quoted": {
        const [l, r] = c[0].t === "SingleQuote" ? "‘’" : "“”";
        out += l;
        go(c[1]);
        out += r;
        break;
      }
      case "Cite":
        if (rich) wrap("cite", c[1]);
        else go(c[1]);
        break;
      case "Code":
        out += rich ? `<code>${c[1]}</code>` : c[1];
        break;
      case "Math":
        out += rich ? `<math>${c[1]}</math>` : c[1];
        break;
      case "RawInline":
        if (rich) out += `<raw>${c[1]}</raw>`;
        break;
      // A Wikilink: ZotLit writes its own title, so only the target counts.
      case "Link":
      case "Image":
        if (c[0][1].includes("wikilink")) out += `[[${c[2][0]}]]`;
        // The identifier of a heading is no part of a citation.
        else if (rich) {
          out += `<${t} ${c[2][0].replace(/^#.*/u, "#")}>`;
          go(c[1]);
          out += `</${t}>`;
        } else go(c[1]);
        break;
      case "Note":
        if (rich) {
          out += "<note>";
          blocks(c);
          out += "</note>";
        }
        break;
      case "Span": {
        const mark = c[0][1].includes("mark");
        const at = out.length;
        if (rich) wrap(mark ? "mark" : "span", c[1]);
        else go(c[1]);
        // ZotLit shows the colour emoji that opens a highlight as the colour of the highlight.
        if (mark && rich)
          out =
            out.slice(0, at) +
            out
              .slice(at)
              .replace(/^<mark>[🔴🟥🟠🟧🟡🟨🟢🟩🔵🟦🟣🟪]/u, "<mark>");
        break;
      }
      default:
        throw new Error(`no inline ${t}`);
    }
  };
  const blocks = (bs) => {
    for (const b of bs)
      if (b.t === "Para" || b.t === "Plain") go(b.c);
      else out += `<${b.t}>`;
  };
  go(inlines);
  return out;
}

export const squash = (s) => s.replaceAll(/[\s ]+/g, " ").trim();

export function groupsOf(doc) {
  const found = [];
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    if (x.t === "Cite") {
      const [cs, text] = x.c;
      found.push({
        raw: squash(canon(text, false)),
        items: cs.map((c) => ({
          citation: c,
          id: c.citationId,
          mode: MODE[c.citationMode.t],
          prefix: c.citationPrefix,
          suffix: c.citationSuffix,
        })),
      });
      for (const c of cs) {
        walk(c.citationPrefix);
        walk(c.citationSuffix);
      }
      return;
    }
    for (const v of Object.values(x)) walk(v);
  };
  walk(doc.blocks);
  return found;
}
