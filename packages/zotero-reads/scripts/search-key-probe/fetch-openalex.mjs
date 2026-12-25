import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

// Downloads real papers (title, authors, year, venue, abstract) from OpenAlex, CC0 1.0. Public data, so the corpus of the
// probe can be made again by anyone. OpenAlex gives at most 10,000 works for one random sample, so the script reads one
// sample for each seed and drops a work that an earlier sample gave.
// Usage: node fetch-openalex.mjs <out.jsonl> <papers>
import { args, print } from "./script.ts";

const [OUT, COUNT] = args("<out> <papers>");
const PER_PAGE = 200;
const PAGES = 50;
const seen = new Set();
const state = `${OUT}.state`;
let from = 0;
if (existsSync(OUT) && existsSync(state)) {
  from = Number(readFileSync(state, "utf8"));
  for (const line of readFileSync(OUT, "utf8").split("\n"))
    if (line) seen.add(JSON.parse(line).id);
} else writeFileSync(OUT, "");
const clean = (text) =>
  (text ?? "")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
const abstractOf = (index) => {
  const words = [];
  for (const [word, places] of Object.entries(index ?? {}))
    for (const place of places) words[place] = word;
  return clean(words.filter((word) => word !== undefined).join(" "));
};
for (
  let request = from;
  seen.size < Number(COUNT) && request < 700;
  request++
) {
  const url = `https://api.openalex.org/works?filter=has_abstract:true,type:article&sample=10000&seed=${11 + Math.floor(request / PAGES)}&per-page=${PER_PAGE}&page=${1 + (request % PAGES)}&select=id,display_name,publication_year,language,authorships,primary_location,abstract_inverted_index`;
  let answer;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok)
        throw new Error(
          `${response.status} ${(await response.text()).slice(0, 200)}`,
        );
      answer = await response.json();
      break;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
    }
  }
  let lines = "";
  for (const work of answer.results) {
    const title = clean(work.display_name);
    const abstract = abstractOf(work.abstract_inverted_index);
    if (
      seen.has(work.id) ||
      title === "" ||
      abstract.length < 100 ||
      seen.size >= Number(COUNT)
    )
      continue;
    seen.add(work.id);
    lines += `${JSON.stringify({
      id: work.id,
      title,
      abstract: abstract.slice(0, 4000),
      year: work.publication_year,
      language: work.language ?? "",
      venue: clean(work.primary_location?.source?.display_name),
      authors: (work.authorships ?? [])
        .slice(0, 12)
        .map((a) => a.author?.display_name ?? "")
        .filter(Boolean),
    })}\n`;
  }
  appendFileSync(OUT, lines);
  writeFileSync(state, String(request + 1));
  if (request % 10 === 0) print(request, seen.size);
}
print("done", seen.size);
