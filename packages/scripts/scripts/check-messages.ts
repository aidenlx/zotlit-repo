#!/usr/bin/env node

import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  compareWithBaseline,
  messageKeys,
  unusedMessageKeys,
} from "#message-usage";
import { getWorkspaceRoot } from "#package-roots";
import {
  catalogKeyProblems,
  companionNameProblems,
  duplicateKeyProblems,
  exampleNameProblems,
} from "#public-copy";

const { writeBaseline } = await yargs(hideBin(process.argv))
  .usage(
    "$0 [--write-baseline]\n\nFail when a message key has no reader or stands twice in one object, or the public copy breaks a naming rule.",
  )
  .option("write-baseline", {
    type: "boolean",
    default: false,
    describe: "write the keys that have no reader into unused-messages.json",
  })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();
const root = await getWorkspaceRoot(import.meta.dirname);
const baselinePath = join(import.meta.dirname, "../unused-messages.json");

const SOURCES = [
  "apps/*/{src,scripts,addon}/**/*.{ts,tsx,mts,js,mjs,xhtml,html}",
  "packages/*/{src,scripts}/**/*.{ts,tsx,mts,js,mjs}",
];
const PUBLIC_COPY = ["messages/*.json"];
const READS_NO_KEY = [
  "**/node_modules/**",
  "**/dist/**",
  "**/generated/**",
  "**/paraglide/**",
  "**/*.test.*",
  "packages/e2e/**",
];

const files = globSync(SOURCES, { cwd: root, exclude: READS_NO_KEY });
const english = JSON.parse(
  readFileSync(join(root, "messages/en.json"), "utf8"),
) as Record<string, unknown>;
const keys = messageKeys(english);
const unused = unusedMessageKeys(
  keys,
  files.map((file) => ({
    path: file,
    text: readFileSync(join(root, file), "utf8"),
  })),
);

const catalogs = globSync(PUBLIC_COPY, {
  cwd: root,
  exclude: READS_NO_KEY,
}).map((file) => ({
  path: file,
  text: readFileSync(join(root, file), "utf8"),
}));
const copyProblems = [
  ...duplicateKeyProblems(catalogs),
  ...catalogKeyProblems(keys.map(({ key }) => key)),
  ...exampleNameProblems(english),
  ...companionNameProblems(catalogs),
];
if (copyProblems.length > 0) {
  console.error(copyProblems.join("\n"));
  process.exitCode = 1;
}

if (writeBaseline) {
  writeFileSync(baselinePath, `${JSON.stringify(unused, null, 2)}\n`);
  console.log(
    `Wrote ${unused.length} keys to ${relative(root, baselinePath)}.`,
  );
} else {
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as string[];
  const { added, used, gone } = compareWithBaseline(unused, baseline, keys);
  const report = [
    [
      added,
      "These message keys have no reader. Remove each from every locale in messages/, or use it:",
    ],
    [
      used,
      `These keys have a reader again. Remove them from ${relative(root, baselinePath)}:`,
    ],
    [
      gone,
      `The catalog no longer holds these keys. Remove them from ${relative(root, baselinePath)}:`,
    ],
  ] as const;
  for (const [list, heading] of report)
    if (list.length > 0)
      console.error([heading, ...list.map((key) => `  ${key}`)].join("\n"));
  if (report.some(([list]) => list.length > 0)) process.exitCode = 1;
}
