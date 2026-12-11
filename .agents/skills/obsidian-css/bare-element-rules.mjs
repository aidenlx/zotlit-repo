#!/usr/bin/env node
// Lists the rules of Obsidian's app.css whose selector matches a bare element:
// a selector with no class or id outside :not(), :is(), :where() and :has().
// These rules are unlayered, so they win over the .zt-root preflight.
// Usage: node bare-element-rules.mjs [--obsidian <version>] [element ...]

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const modulesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../node_modules",
);
const args = process.argv.slice(2);
const at = args.indexOf("--obsidian");
const version =
  at === -1
    ? readdirSync(modulesDir)
        .filter((name) => name.startsWith(".ob-rev-"))
        .map((name) => name.slice(".ob-rev-".length))
        .filter((v) => existsSync(join(modulesDir, `.ob-rev-${v}`, "app.css")))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .at(-1)
    : args[at + 1];
const elements = at === -1 ? args : args.filter((_, i) => i !== at && i !== at + 1);
const cssPath = version && join(modulesDir, `.ob-rev-${version}`, "app.css");
if (!cssPath || !existsSync(cssPath)) {
  console.error(
    "No extracted Obsidian build with app.css. Run /obsidian-asar-extract first.",
  );
  process.exit(2);
}

const splitList = (list) => {
  const parts = [""];
  let depth = 0;
  for (const char of list) {
    if (char === "(") depth++;
    else if (char === ")") depth--;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
};
const withoutArguments = (selector) => {
  let out = "";
  let depth = 0;
  for (const char of selector) {
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0) out += char;
  }
  return out;
};
const isBare = (selector) =>
  !/[.#]/.test(withoutArguments(selector)) && !/^(html|body|:root)\b/.test(selector);
const names = (selector) => withoutArguments(selector).match(/(?<![\w-])[a-z][\w-]*/g) ?? [];

const css = readFileSync(cssPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const context = [];
let prelude = "";
for (const char of css) {
  if (char === "{") {
    context.push(prelude.trim());
    prelude = "";
  } else if (char === "}") {
    const selectors = context.pop() ?? "";
    const declarations = prelude
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d && !d.startsWith("--"));
    prelude = "";
    const nested = context.some((c) => !c.startsWith("@media") && !c.startsWith("@supports"));
    if (selectors.startsWith("@") || nested) continue;
    const bare = splitList(selectors).filter(isBare);
    if (bare.length === 0 || declarations.length === 0) continue;
    if (elements.length > 0 && !bare.some((s) => names(s).some((n) => elements.includes(n)))) continue;
    const media = context.length > 0 ? `${context.join(" ")} ` : "";
    console.log(`${media}${bare.join(", ")} { ${declarations.join("; ")} }`);
  } else {
    prelude += char;
  }
}
