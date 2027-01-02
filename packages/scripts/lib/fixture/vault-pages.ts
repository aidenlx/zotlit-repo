import { regex } from "@zotlit/config/regex";

import { SEEDED_CITATION_KEYS } from "./spec.ts";

const PAGES_DIR = "packages/scripts/lib/fixture/vault-pages/";

const CODE_SPAN = regex("`[^`\\n]+`", "g");
const FENCE = regex("^(?<marker>`{3,}|~{3,})");
const CITATION_KEY = regex(
  "(?<![\\p{L}\\p{N}_])@(?<key>[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_]|[:.#$%&+?<>~/-](?=[\\p{L}\\p{N}_]))*)",
  "gu",
);

export function checkFixturePages(
  tracked: readonly string[],
  read: (path: string) => string,
): string[] {
  return tracked
    .filter((path) => path.startsWith(PAGES_DIR) && path.endsWith(".md"))
    .flatMap((path) => [
      ...new Set(
        citationKeys(read(path))
          .filter((key) => !Object.hasOwn(SEEDED_CITATION_KEYS, key))
          .map(
            (key) =>
              `${path} cites @${key}, which SEEDED_CITATION_KEYS does not declare: declare it in packages/scripts/lib/fixture/spec.ts with its expected resolution.`,
          ),
      ),
    ]);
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
