import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { assertRuleDescriptions } from "@zotlit/config/oxlint-rule-docs";

import plugin, {
  classToken,
  documentScope,
  noRawColor,
  zprPrefix,
} from "./oxlint-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  cwd: import.meta.dirname,
  languageOptions: { parserOptions: { lang: "ts" } },
});

const filename = join(import.meta.dirname, "../src/core/viewer/example.ts");
const namespace = 'import * as Effect from "effect/Effect";\n';
const unscoped = [{ messageId: "unscoped" }];

tester.run("document-scope", documentScope, {
  valid: [
    `${namespace}Effect.runSyncWith(readerServices)(record);`,
    `${namespace}Effect.forkIn(flow, scope);`,
    'import { Effect } from "./not-effect.ts";\nEffect.runPromise(flow);',
    "const Effect = { runFork: () => 0 };\nEffect.runFork();",
  ].map((code) => ({ code, filename })),
  invalid: [
    `${namespace}Effect.runPromiseWith(readerServices)(flow);`,
    `${namespace}Effect.runCallbackWith(readerServices)(flow);`,
    `${namespace}Effect.runFork(flow);`,
    `${namespace}Effect.runSync(Effect.forkDetach(flow));`,
    'import { Effect } from "effect";\nEffect.runPromise(flow);',
    'import { runForkWith } from "effect/Effect";\nrunForkWith(readerServices)(flow);',
  ].map((code) => ({ code, filename, errors: unscoped })),
});

const chrome = join(import.meta.dirname, "../src/core/chrome/example.tsx");
const pluginPrefix = [{ messageId: "pluginPrefix" }];

tester.run("zpr-prefix", zprPrefix, {
  valid: [
    'const a = <div className="zpr:flex zpr:gap-1" />;',
    'const css = "data-zt-covered";',
  ].map((code) => ({ code, filename: chrome })),
  invalid: [
    'const a = <div className="zt:flex" />;',
    'const ROW = "zpr:flex zt:gap-2";',
    "el.className = `zt:${size}`;",
    'const a = <div className="!zt:p-1" />;',
  ].map((code) => ({ code, filename: chrome, errors: pluginPrefix })),
});

const adapter = join(import.meta.dirname, "../src/obsidian/example.ts");

tester.run("zpr-prefix outside src/core", zprPrefix, {
  valid: ['const cls = "zpr-root";'].map((code) => ({
    code,
    filename: adapter,
  })),
  invalid: ['const cls = "zpr-root zpr:flex";', "el.cls = `zpr:${size}`;"].map(
    (code) => ({
      code,
      filename: adapter,
      errors: [{ messageId: "outsideCore" }],
    }),
  ),
});

const className = (name: string) => ({
  code: `const a = <div className="zpr:flex ${name}" />;`,
  filename: chrome,
});
const rawColor = [{ messageId: "rawColor" }];

tester.run("no-raw-color", noRawColor, {
  valid: [
    "zpr:bg-(--zpr-mark-color)",
    "zpr:[scrollbar-gutter:stable]",
    "zpr:landscape:pr-[max(--spacing(3),var(--zotlit-keyboard-button-width,0px))]",
    "zpr:data-[phase=red]:text-error",
    "zpr:bg-[color-mix(in_srgb,currentColor_20%,transparent)]",
    "zpr:[mask:url(#fade)]",
    "zpr:transition-[background,color]",
  ].map(className),
  invalid: [
    ...[
      "zpr:bg-[#fff]",
      "!zpr:hover:bg-[#fff]/50",
      "zpr:[color:red]",
      "zpr:shadow-[0_0_0_1px_red]",
      "zpr:data-[phase=done]:text-[oklch(0.7_0.1_20)]",
      "zpr:bg-[rgb(0_0_0/var(--zpr-dim))]",
      "zpr:text-(--zpr-mark-color,hsl(0_0%_0%))",
    ].map(className),
    { code: "el.className = `${base} zpr:bg-[#fff]`;", filename: chrome },
  ].map((seeded) => ({ ...seeded, errors: rawColor })),
});

const wrapper = join(
  import.meta.dirname,
  "../src/core/chrome/native/example.tsx",
);
const noStyle = [{ messageId: "noStyle" }];

tester.run("class-token", classToken, {
  valid: [
    {
      code: 'const a = <div className="zpr-root !zpr:p-0 zpr:flex" data-x="flex" />;',
      filename: chrome,
    },
    { code: 'const a = <div className="pdfViewer" />;', filename: chrome },
    { code: 'const name = "flex";', filename: chrome },
    {
      code: 'const a = <button className="clickable-icon zpr:min-h-8" />;',
      filename: wrapper,
    },
  ],
  invalid: [
    ...[
      'const a = <div className="flex" />;',
      'const a = <div className="zpr:flex gap-1" />;',
      'const a = <div className={on ? "zpr:flex" : "hidden"} />;',
      'const ROW = "zpr:flex gap-2";',
      'el.className = "status";',
      'const row = cva("rounded");',
      'const a = <button className="clickable-icon zpr:min-h-8" />;',
    ].map((code) => ({ code, filename: chrome })),
    { code: 'const a = <button className="flex" />;', filename: wrapper },
  ].map((seeded) => ({ ...seeded, errors: noStyle })),
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});
