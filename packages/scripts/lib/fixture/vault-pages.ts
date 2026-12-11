import { posix } from "node:path";

import { regex } from "@zotlit/config/regex";

import { SEEDED_CITATION_KEYS } from "./spec.ts";

const FIXTURE_DOC = "docs/fixture.md";
const PAGES_DIR = "packages/scripts/lib/fixture/vault-pages/";
const LISTING_SECTIONS = ["Use the Fixture Vault", "Run a Paired Run"];

const CODE_SPAN = regex("`(?<span>[^`\\n]+)`", "g");
const FENCE = regex("^(?<marker>`{3,}|~{3,})");
const CITATION_KEY = regex(
  "(?<![\\p{L}\\p{N}_])@(?<key>[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_]|[:.#$%&+?<>~/-](?=[\\p{L}\\p{N}_]))*)",
  "gu",
);

export function checkFixturePages(
  tracked: readonly string[],
  read: (path: string) => string,
): string[] {
  const doc = read(FIXTURE_DOC);
  const listed = codeSpans(
    LISTING_SECTIONS.map((heading) => section(doc, heading)).join("\n"),
  );
  return tracked
    .filter((path) => path.startsWith(PAGES_DIR) && path.endsWith(".md"))
    .flatMap((path) => {
      const page = path.slice(PAGES_DIR.length);
      const problems = citationKeys(read(path))
        .filter((key) => !Object.hasOwn(SEEDED_CITATION_KEYS, key))
        .map(
          (key) =>
            `${path} cites @${key}, which SEEDED_CITATION_KEYS does not declare: declare it in packages/scripts/lib/fixture/spec.ts with its expected resolution.`,
        );
      if (!listed.has(page) && !listed.has(posix.basename(page)))
        problems.unshift(
          `${path} has no entry in ${FIXTURE_DOC}: list the page in backticks, with its cases and how to run them, under "Use the Fixture Vault", or under "Run a Paired Run" when its cases need a Paired Run.`,
        );
      return [...new Set(problems)];
    });
}

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start < 0) return "";
  const end = markdown.indexOf("\n## ", start + 1);
  return markdown.slice(start, end < 0 ? undefined : end);
}

function codeSpans(markdown: string): Set<string> {
  const spans = new Set<string>();
  for (let match; (match = CODE_SPAN.exec(markdown));)
    spans.add(match.groups.span);
  return spans;
}

function citationKeys(markdown: string): string[] {
  const prose: string[] = [];
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const marker = FENCE.exec(line.trimStart())?.groups.marker;
    if (fence === undefined) {
      if (marker === undefined) prose.push(line);
      else fence = marker;
    } else if (marker?.startsWith(fence)) {
      fence = undefined;
    }
  }
  const text = prose.join("\n").replaceAll(CODE_SPAN, "");
  const keys: string[] = [];
  for (let match; (match = CITATION_KEY.exec(text));)
    keys.push(match.groups.key);
  return keys;
}
