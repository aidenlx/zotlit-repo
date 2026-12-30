import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format } from "oxfmt";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import config from "@zotlit/config/oxfmt";

const { data } = await yargs(hideBin(process.argv))
  .option("data", {
    type: "string",
    demandOption: true,
    requiresArg: true,
    describe: "Path to the extracted citation-reader-data package",
  })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();
const read = (path) => readFileSync(join(data, path), "utf8");
const pandoc = (path) => read(`pandoc/src/Text/Pandoc/${path}`);
const tags = pandoc("Readers/HTML/TagCategories.hs");
const latex = pandoc("Readers/LaTeX.hs");
const commands = latex
  .split("blockCommands = M.fromList")[1]
  .split("skipSameFileToks ::")[0];

function strings(source, declaration) {
  const list = source.split(declaration)[1].split("[")[1].split("]")[0];
  return Array.from(list.matchAll(/"([^"]+)"/g), (match) => match[1]);
}

const tables = {
  SCHEMES: strings(pandoc("URI.hs"), "schemes ="),
  ABBREVIATIONS: read("pandoc/data/abbreviations").trim().split("\n"),
  BLOCK_TAGS: ["blockHtmlTags", "blockDocBookTags", "epubTags"].flatMap(
    (name) => strings(tags, `${name} =`),
  ),
  EITHER_TAGS: strings(tags, "eitherBlockOrInline ="),
  VOID: strings(tags, "voidTags  ="),
  BLOCK_COMMANDS: [
    ...Array.from(
      commands.matchAll(/^\s*[[,]\s*\("([^"]+)",/gm),
      (match) => match[1],
    ),
    ...strings(latex, "treatAsBlock ="),
    ...strings(commands, "name <-").filter((name) => name.endsWith("box")),
  ],
};

const locale = read("citeproc/locales/en-US.xml");
const locators = strings(pandoc("Citeproc/Locator.hs"), "locatorTerms =");
const forms = Array.from(
  locale.matchAll(/<term name="([^"]+)"[^>]*>([\s\S]*?)<\/term>/g),
);
forms.reverse();
const terms = [];
for (const locator of locators.reverse()) {
  for (const [, name, body] of forms) {
    if (name !== locator) continue;
    const words = Array.from(body.matchAll(/<(?:single|multiple)>([^<]+)</g));
    for (const [, word] of words.reverse())
      terms.push([word.toLowerCase(), name]);
  }
}

async function generate(file, source) {
  const path = join(
    import.meta.dirname,
    "../../citations/src/worker/citation-reader",
    file,
  );
  const { code, errors } = await format(path, source, config);
  if (errors.length > 0) throw new Error(JSON.stringify(errors));
  writeFileSync(path, code);
}

const sets = Object.entries(tables)
  .map(
    ([name, words]) =>
      `export const ${name} = new Set(${JSON.stringify([...new Set(words)].join(" "))}.split(" "));`,
  )
  .join("\n");
await generate(
  "tables.ts",
  `// Generated from the pinned Pandoc: URI.hs, Readers/HTML/TagCategories.hs, data/abbreviations.
${sets}`,
);
await generate(
  "terms.ts",
  `// Generated from locales/en-US.xml of citeproc 0.14.3: the terms that name a locator.
export const LOCATOR_TERMS: ReadonlyMap<string,string> = new Map(Object.entries(${JSON.stringify(Object.fromEntries(terms), null, 2)}));`,
);
