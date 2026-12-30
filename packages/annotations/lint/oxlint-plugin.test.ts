import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OxlintConfig } from "oxlint";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it } from "vitest";

import { vanillaDom } from "./oxlint-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  cwd: import.meta.dirname,
  languageOptions: { parserOptions: { lang: "tsx" } },
});

const filename = join(
  import.meta.dirname,
  "../src/obsidian/pdf-annotation-editor/render.tsx",
);
const jsx = [{ messageId: "jsx" }];

tester.run("vanilla-dom", vanillaDom, {
  valid: [
    'const mark = document.createElementNS(svg, "path");',
    "el.createDiv({ cls: 'zt-mark' });",
  ].map((code) => ({ code, filename })),
  invalid: [
    "export const mark = <path d={d} />;",
    "export const marks = <>{paths}</>;",
    "render(<g><path d={d} /></g>, layer);",
  ].map((code) => ({ code, filename, errors: jsx })),
});

it("refuses Preact in a file that draws into a page, and passes it in the other files of the editor", async () => {
  const { default: config } = (await import(
    join(import.meta.dirname, "../oxlint.config.ts")
  )) as { default: OxlintConfig };
  const pageLayers = config.overrides?.find(
    ({ rules }) => rules?.["zotlit-annotations/vanilla-dom"] !== undefined,
  );
  const dir = mkdtempSync(join(tmpdir(), "zotlit-vanilla-dom-"));
  try {
    writeFileSync(
      join(dir, "oxlint.json"),
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [join(import.meta.dirname, "oxlint-plugin.ts")],
        overrides: [pageLayers],
      }),
    );
    const editor = "src/obsidian/pdf-annotation-editor";
    mkdirSync(join(dir, editor), { recursive: true });
    const cases = {
      [`${editor}/render.ts`]: 'export { render } from "preact";',
      [`${editor}/render.tsx`]: "export const mark = <path />;",
      [`${editor}/surface.ts`]: 'export { Panel } from "./tool-panel.tsx";',
      [`${editor}/tool-panel.tsx`]:
        'import { render } from "preact";\nexport const show = (el: Element) => render(<p />, el);',
    };
    for (const [name, code] of Object.entries(cases))
      writeFileSync(join(dir, name), code);
    const oxlint = join(
      dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
      "bin/oxlint",
    );
    let output: string;
    try {
      output = execFileSync(
        process.execPath,
        [
          oxlint,
          "-c",
          "oxlint.json",
          "--format",
          "json",
          ...Object.keys(cases),
        ],
        { cwd: dir, encoding: "utf8" },
      );
    } catch (error) {
      output = (error as { stdout: string }).stdout;
    }
    const { diagnostics } = JSON.parse(output) as {
      diagnostics: readonly {
        filename: string;
        message: string;
        help?: string;
      }[];
    };
    expect(diagnostics.map(({ filename }) => filename).toSorted()).toEqual([
      `${editor}/render.ts`,
      `${editor}/render.tsx`,
      `${editor}/surface.ts`,
    ]);
    for (const { message, help } of diagnostics)
      expect(`${message} ${help}`).toContain("vanilla DOM");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
