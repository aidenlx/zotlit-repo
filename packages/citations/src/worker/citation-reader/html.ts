// One HTML tag at a `<`, as tagsoup 0.14.8's lexer and Pandoc's htmlTag (Readers/HTML.hs) read it.
import { isAlnum, isLetter } from "./chars.ts";
import { BLOCK_TAGS, EITHER_TAGS, VOID } from "./tables.ts";

export { VOID };
export const VERBATIM = new Set(["pre", "style", "script", "textarea"]);

export interface Tag {
  readonly kind: "open" | "close" | "comment";
  readonly name: string;
  readonly attrs: Map<string, string>;
  readonly end: number;
  /** `<x/>`: tagsoup gives an opening and a closing tag. */
  readonly self?: boolean;
}

const white = (c: number) => c === 32 || (c >= 9 && c <= 13 && c !== 11);
const isName = (name: string) => {
  if (name === "" || !isLetter(name.codePointAt(0)!)) return false;
  for (const ch of name) {
    const c = ch.codePointAt(0)!;
    if (!(isAlnum(c) || c === 58 || c === 45 || c === 95)) return false;
  }
  return true;
};
const NONE = new Map<string, string>();

/** With `strict`, a tag that Pandoc's htmlTag takes; without it, each tag that tagsoup gives. */
export function readTag(s: string, at: number, strict = true): Tag | null {
  const n = s.length;
  let i = at + 1;
  let c = s.charCodeAt(i);
  if (c === 33) {
    // A comment ends at the first `-->`. tagsoup ends it at `--!>` and `-- >` too, and there Pandoc fails.
    if (!s.startsWith("--", i + 1)) {
      if (strict) return null;
      const end = s.startsWith("[CDATA[", i + 1)
        ? s.indexOf("]]>", i) + 3
        : s.indexOf(">", i) + 1;
      return { kind: "comment", name: "", attrs: NONE, end: end > i ? end : n };
    }
    const close = /--(?:!|\s+)?>/g;
    close.lastIndex = i + 3;
    if (s[i + 3] === ">" || s.startsWith("->", i + 3))
      return strict
        ? null
        : {
            kind: "comment",
            name: "",
            attrs: NONE,
            end: s.indexOf(">", i) + 1,
          };
    const m = close.exec(s);
    if (!strict)
      return {
        kind: "comment",
        name: "",
        attrs: NONE,
        end: m ? close.lastIndex : n,
      };
    return m && m[0] === "-->"
      ? { kind: "comment", name: "", attrs: NONE, end: m.index + 3 }
      : null;
  }
  const shut = c === 47;
  const xml = c === 63;
  if (shut || xml) c = s.charCodeAt(++i);
  const first = s.codePointAt(i) ?? 0;
  if (!(isLetter(first) || (shut && c === 63))) return null;
  const from = i;
  while (
    i < n &&
    !white((c = s.charCodeAt(i))) &&
    c !== 47 &&
    c !== 62 &&
    !(xml && c === 63)
  )
    i++;
  const name = (xml ? "?" : "") + s.slice(from, i).toLowerCase();
  // A name that cannot be one makes Pandoc fail, wherever the tag ends.
  if (
    strict &&
    !xml &&
    !name.startsWith("?") &&
    (!isName(name) || name.endsWith(":"))
  )
    return null;
  let attrs = NONE;
  let state: "beforeAttribute" | "afterName" = "beforeAttribute";
  let last = "";
  for (;;) {
    if (i >= n)
      return strict
        ? null
        : { kind: shut ? "close" : "open", name, attrs, end: n };
    c = s.charCodeAt(i);
    if (white(c)) {
      i++;
      continue;
    }
    if (c === 47) {
      if (!xml && s.charCodeAt(i + 1) === 62) {
        // tagsoup gives the closing half the position of the opening, so any `>` can be the end.
        const end = s.indexOf(">", at) + 1;
        return {
          kind: shut ? "close" : "open",
          name,
          attrs,
          end: shut || !strict ? i + 2 : end,
          self: !shut,
        };
      }
      i++;
      state = "beforeAttribute";
      continue;
    }
    if (c === 62)
      return { kind: shut ? "close" : "open", name, attrs, end: i + 1 };
    if (xml && c === 63) {
      i++;
      if (s.charCodeAt(i) === 62)
        return { kind: "open", name, attrs, end: i + 1 };
      state = "beforeAttribute";
      continue;
    }
    if (c === 61 && state === "afterName") {
      i++;
      while (i < n && white(s.charCodeAt(i))) i++;
      if (i >= n) continue;
      c = s.charCodeAt(i);
      state = "beforeAttribute";
      if (c === 62 || (xml && c === 63)) continue;
      let value: string;
      if (c === 34 || c === 39) {
        const end = s.indexOf(String.fromCharCode(c), i + 1);
        if (end < 0) {
          i = n;
          continue;
        }
        value = s.slice(i + 1, end);
        i = end + 1;
      } else {
        const start = i;
        while (
          i < n &&
          !white((c = s.charCodeAt(i))) &&
          c !== 62 &&
          !(xml && c === 63)
        )
          i++;
        value = s.slice(start, i);
      }
      if (attrs.get(last) === "") attrs.set(last, value);
      continue;
    }
    const start = i++;
    while (
      i < n &&
      !white((c = s.charCodeAt(i))) &&
      c !== 47 &&
      c !== 61 &&
      c !== 62 &&
      !(xml && c === 63)
    )
      i++;
    last = s.slice(start, i).toLowerCase();
    if (strict && !xml && !shut && !isName(last)) return null;
    if (attrs === NONE) attrs = new Map();
    if (!attrs.has(last)) attrs.set(last, "");
    state = "afterName";
  }
}

export function isInlineTag(t: Tag): boolean {
  if (t.kind === "comment") return true;
  if (t.name === "script")
    return (
      t.kind === "close" || (t.attrs.get("type") ?? "").startsWith("math/tex")
    );
  return (
    t.name === "style" || t.name.startsWith("?") || !BLOCK_TAGS.has(t.name)
  );
}
export const isBlockTag = (t: Tag): boolean =>
  t.kind === "comment" ||
  t.name.startsWith("?") ||
  BLOCK_TAGS.has(t.name) ||
  EITHER_TAGS.has(t.name);

/** Where the element that starts at `at` ends: at its closing tag, or -1. With `implicit`, the rules of HTML for elements that another one
 * closes count (htmlElementTags); without, only the tags of its own name do (htmlInBalanced'). */
// oxlint-disable-next-line max-params -- Pass the input and the parser options separately.
export function elementEnd(
  s: string,
  at: number,
  implicit: boolean,
  test: (tag: Tag) => boolean,
): number {
  const first = readTag(s, at, false);
  if (
    first === null ||
    first.kind !== "open" ||
    !test(first) ||
    VOID.has(first.name)
  )
    return -1;
  if (first.self) return s.indexOf(">", at) + 1;
  let stack = [first.name];
  for (let i = first.end, script = first.name === "script"; ;) {
    if (script) {
      const m = /<\/script(?=[\s/>?]|$)/gi;
      m.lastIndex = i;
      i = m.exec(s)?.index ?? -1;
    } else i = s.indexOf("<", i);
    if (i < 0) return -1;
    const tag = readTag(s, i, false);
    script = false;
    if (tag === null) {
      i++;
      continue;
    }
    if (tag.kind === "open") {
      script = tag.name === "script" && !tag.self;
      if (implicit) {
        while (stack.length > 0 && closes(tag.name, stack.at(-1)!)) stack.pop();
        if (stack.length === 0) return -1;
        if (!VOID.has(tag.name)) stack.push(tag.name);
      } else if (tag.name === first.name) stack.push(tag.name);
    }
    if (tag.kind === "close" || tag.self) {
      const k = stack.lastIndexOf(tag.name);
      if (k === 0) return s.indexOf(">", i) + 1;
      if (k > 0) stack = stack.slice(0, k);
    }
    i = tag.end;
  }
}

const set = (s: string) => new Set(s.split(" "));
const CLOSES_P = set(
  "address article aside blockquote dir div dl fieldset footer form h1 h2 h3 h4 h5 h6 header hr main menu nav ol p pre section table ul",
);
const HEADING = set("h1 h2 h3 h4 h5 h6 p");
const CLOSES_HEADING = set("h1 h2 h3 h4 h5 h6 dl ol ul table div main p");
const SAME = set("a li col optgroup option form label map object");
const BY: Record<string, Set<string>> = {
  body: set("head"),
  th: set("th td"),
  td: set("th td"),
  tr: set("th td tr colgroup"),
  dd: set("dt dd"),
  dt: set("dt dd"),
  rt: set("rb rt rtc"),
  colgroup: set("col"),
  optgroup: set("option"),
  thead: set("colgroup"),
  tfoot: set("thead colgroup"),
  tbody: set("tbody tfoot thead colgroup"),
};
function closes(x: string, t: string): boolean {
  if (t === "body" || t === "html") return false;
  if (
    (x === t && SAME.has(x)) ||
    BY[x]?.has(t) ||
    (t === "p" && CLOSES_P.has(x))
  )
    return true;
  if (
    t === "meta" ||
    t === "option" ||
    t === "style" ||
    t === "script" ||
    t === "textarea" ||
    t === "title"
  )
    return true;
  if (
    (t === "select" && x !== "option") ||
    (CLOSES_HEADING.has(x) && HEADING.has(t))
  )
    return true;
  return BLOCK_TAGS.has(x) && !BLOCK_TAGS.has(t) && !EITHER_TAGS.has(t);
}
