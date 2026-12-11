#!/usr/bin/env node

import type { Rule, Selector, SelectorComponent } from "lightningcss";
import { transform } from "lightningcss";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "#package-roots";

const BUILD_PREFIX = ".ob-rev-";
const ARGUMENT_PSEUDOS = new Set(["not", "is", "where", "has"]);
const ROOT_ELEMENTS = new Set(["html", "body"]);
const MEDIA_RULES = new Set<Rule["type"]>(["media", "supports"]);

const modulesDir = join(
  await getWorkspaceRoot(import.meta.dirname),
  "node_modules",
);
const builds = readdirSync(modulesDir)
  .filter((name) => name.startsWith(BUILD_PREFIX))
  .map((name) => name.slice(BUILD_PREFIX.length))
  .filter((version) => existsSync(appCss(version)))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

function appCss(version: string): string {
  return join(modulesDir, `${BUILD_PREFIX}${version}`, "app.css");
}

function extractedBuild(version: string): string {
  if (!builds.includes(version))
    throw new Error(
      `Give --obsidian one of the extracted builds (${builds.join(", ") || "none"}), or run /obsidian-asar-extract for Obsidian ${version || "<version>"}.`,
    );
  return version;
}

const outsideArguments = (selector: Selector): SelectorComponent[] =>
  selector.filter(
    (part) =>
      !(part.type === "pseudo-class" && ARGUMENT_PSEUDOS.has(part.kind)),
  );

function isBare(selector: Selector): boolean {
  const [first] = selector;
  const atRoot =
    (first?.type === "type" && ROOT_ELEMENTS.has(first.name)) ||
    (first?.type === "pseudo-class" && first.kind === "root");
  return (
    !atRoot &&
    outsideArguments(selector).every(
      (part) => part.type !== "class" && part.type !== "id",
    )
  );
}

const elementsOf = (selector: Selector): string[] =>
  outsideArguments(selector).flatMap((part) =>
    part.type === "type" ? [part.name] : [],
  );

const epilogue = `A rule matches a bare element when one of its selectors has no class and no id outside ${[...ARGUMENT_PSEUDOS].map((name) => `:${name}()`).join(", ")}, and does not start at ${[...ROOT_ELEMENTS, ":root"].join(", ")}. Obsidian's stylesheet is unlayered, so these rules win over the .zt-root preflight.

The script reads node_modules/${BUILD_PREFIX}<version>/app.css, which /obsidian-asar-extract writes. It prints each rule with only its bare selectors, outside a rule other than ${[...MEDIA_RULES].map((type) => `@${type}`).join(" and ")}, and leaves out custom properties.

Extracted builds: ${builds.join(", ") || "none"}.`;

await yargs(hideBin(process.argv))
  .scriptName("bare-element-rules")
  .command(
    "$0 [elements..]",
    "list the rules of Obsidian's app.css that match a bare element",
    (y) =>
      y
        .positional("elements", {
          describe:
            "list only the rules whose bare selectors name one of these elements",
          type: "string",
          array: true,
        })
        .option("obsidian", {
          describe: "the Obsidian version to read",
          type: "string",
          defaultDescription: "the newest extracted build",
          coerce: extractedBuild,
        }),
    async ({ elements = [], obsidian }) => {
      const version = obsidian ?? builds.at(-1);
      if (version === undefined)
        throw new Error(
          `No extracted Obsidian build has app.css in node_modules/${BUILD_PREFIX}*. Run /obsidian-asar-extract, then run this script again.`,
        );
      let count = 0;
      const countBefore: number[] = [];
      const { code } = transform({
        filename: "app.css",
        code: await readFile(appCss(version)),
        errorRecovery: true,
        visitor: {
          Rule(rule) {
            if (MEDIA_RULES.has(rule.type)) countBefore.push(count);
            else if (rule.type !== "style") return [];
            return undefined;
          },
          Selector: (selector) => (isBare(selector) ? undefined : []),
          Declaration: {
            custom: ({ name }) => (name.startsWith("--") ? [] : undefined),
          },
          RuleExit(rule) {
            if (MEDIA_RULES.has(rule.type))
              return countBefore.pop() === count ? [] : undefined;
            if (rule.type === "style") {
              const { selectors, declarations } = rule.value;
              const named =
                elements.length === 0 ||
                selectors.some((selector) =>
                  elementsOf(selector).some((name) => elements.includes(name)),
                );
              if (
                selectors.length === 0 ||
                [
                  ...(declarations.declarations ?? []),
                  ...(declarations.importantDeclarations ?? []),
                ].length === 0 ||
                !named
              )
                return [];
              count++;
            }
            return undefined;
          },
        },
      });
      console.log(code.toString().trim());
      console.log(
        `${count} rules of Obsidian ${version} match a bare element.`,
      );
    },
  )
  .epilogue(epilogue)
  .strict()
  .version(false)
  .wrap(null)
  .fail((message, error) => {
    console.error(
      `bare-element-rules: ${error instanceof Error ? error.message : message}`,
    );
    process.exit(1);
  })
  .parseAsync();
