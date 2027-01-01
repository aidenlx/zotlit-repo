import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it } from "vitest";

import { assertRuleDescriptions } from "@zotlit/config/oxlint-rule-docs";

import plugin, { noClass } from "./oxlint-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const packageRoot = join(import.meta.dirname, "..");
const filename = join(packageRoot, "src/example.tsx");
const ownClass = [{ messageId: "ownClass" }];

const tester = new RuleTester({
  cwd: packageRoot,
  languageOptions: { parserOptions: { lang: "tsx" } },
});

tester.run("no-class", noClass, {
  valid: [
    "const Part = (props) => <div className={props.className} />;",
    "const Part = ({ className, ...props }) => <div {...props} className={className} />;",
    'const Part = ({ as, className }) => <div className={as === "row" && className} />;',
    "const Part = ({ className }) => { el.classList.add(...className); };",
  ].map((code) => ({ code, filename })),
  invalid: [
    'const Part = () => <div className="clickable-icon" />;',
    'const ROW = "zpr:flex zpr:gap-1"; const Part = () => <div className={ROW} />;',
    'const ICON = "clickable-icon" as const; const Part = () => <div className={ICON} />;',
    "const gap = (size) => `zpr:gap-${size}`;",
    "const Part = ({ className }) => <div className={`${className} row`} />;",
    'const Part = ({ on, className }) => <div className={on ? "active" : className} />;',
    'const Part = ({ className }) => <div className={className + " row"} />;',
    'const Part = ({ className = "row" }) => <div className={className} />;',
    "const Part = ({ className, on }) => <div class={cx(className, on)} />;",
    'el.className = "row";',
    'el.classList.toggle("row", on);',
    'const SKIN = { row: "!zt:p-1" };',
  ].map((code) => ({ code, filename, errors: ownClass })),
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});

/** Lints the files under the config of this package, with the type checks off: a temporary folder has no type-aware linter. */
function lintedCodes(files: Record<string, string>): Record<string, string[]> {
  using root = mkdtempDisposableSync(join(tmpdir(), "zotlit-ui-lint-"));
  const config = `import config from ${JSON.stringify(pathToFileURL(join(packageRoot, "oxlint.config.ts")).href)};
export default { ...config, options: { typeAware: false, typeCheck: false } };
`;
  mkdirSync(join(root.path, "src"));
  for (const [file, text] of Object.entries({
    "oxlint.config.ts": config,
    ...files,
  }))
    writeFileSync(join(root.path, file), text);
  const oxlint = join(
    dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
    "bin/oxlint",
  );
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [oxlint, "--format=json", "src"],
    { cwd: root.path, encoding: "utf8" },
  );
  if (!stdout.startsWith("{"))
    throw new Error(`oxlint gave no JSON report:\n${stdout}\n${stderr}`);
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: { code: string; filename: string }[];
  };
  return Object.fromEntries(
    Object.keys(files).map((file) => [
      file,
      diagnostics.filter((d) => d.filename === file).map(({ code }) => code),
    ]),
  );
}

it("the package config refuses a host, a ZotLit, a Preact and a class import in a part", () => {
  const importing = (specifier: string) =>
    `import { value } from "${specifier}";\n\nexport const copy = value;\n`;
  const refused = "eslint(no-restricted-imports)";
  expect(
    lintedCodes({
      "src/obsidian.ts": importing("obsidian"),
      "src/kit.ts": importing("@zotlit/obsidian-kit/notice.ts"),
      "src/preact.ts": importing("preact/hooks"),
      "src/clsx.ts": importing("clsx"),
      "src/react.ts": importing("react"),
    }),
  ).toEqual({
    "src/obsidian.ts": [refused],
    "src/kit.ts": [refused],
    "src/preact.ts": [refused],
    "src/clsx.ts": [refused],
    "src/react.ts": [],
  });
});
