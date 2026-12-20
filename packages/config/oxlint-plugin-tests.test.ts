import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noEvalCapture,
  noFixedWait,
  noPressBeforeStands,
  noClassAssertion,
  noMarkupAssertion,
  noMountedViewTest,
  noMutationObserver,
  noSourceText,
  noInternalMock,
  noTypedArgName,
  noPollAdapter,
  noPollWrapper,
  noGeneratedPollLabel,
  noStringTransport,
  noRawMenuItem,
  noRawWindowFocus,
  noTestOutput,
  noRealClock,
  noUiSurfaceAssertion,
} from "./oxlint-plugin-tests.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

const ztClass = [{ messageId: "ztClass" }];

// The fixture workspace has no node_modules, so each of its packages resolves only its own name.
const inWorkspace = (path: string) =>
  join(import.meta.dirname, "__fixtures__/workspace", path);

const kernelTest = inWorkspace(
  "packages/plugin-kernel/src/citekey-reading/render.test.ts",
);

tester.run("no-class-assertion", noClassAssertion, {
  valid: [
    'expect(el.textContent).toBe("Preview unavailable")',
    'expect(el.dataset.state).toBe("open")',
    'expect(el.classList.contains("is-active")).toBe(true)',
    'render(<div className="zt:flex" />)',
    "expect(render(\"{% render 'annotation', zt: annotation %}\")).toEqual([])",
    "const data = { zt: { title: 'x' } }",
    `import { RuleTester } from "oxlint/plugins-dev";
     const cases = new RuleTester();
     cases.run("rule", rule, {
       valid: ['root.querySelector(".zt\\\\:hidden")'].map((code) => ({ code })),
       invalid: ['expect(el.classList.contains("zt:sr-only")).toBe(true)'],
     });`,
  ],
  invalid: [
    {
      code: `import { RuleTester } from "./rule-tester.ts";
       const cases = new RuleTester();
       cases.run("rule", rule, { valid: ['el.classList.contains("zt:sr-only")'] });`,
      errors: ztClass,
    },
    {
      code: `import { RuleTester } from "oxlint/plugins-dev";
       const cases = { run() {} };
       cases.run("rule", rule, { valid: ['el.classList.contains("zt:sr-only")'] });`,
      errors: ztClass,
    },
    {
      code: `import { RuleTester } from "oxlint/plugins-dev";
       const cases = new RuleTester();
       cases.describe('el.classList.contains("zt:sr-only")');`,
      errors: ztClass,
    },
    {
      code: 'expect(el.classList.contains("zt:sr-only")).toBe(true)',
      errors: ztClass,
    },
    {
      code: 'return node.classList.contains("zt:border-green")',
      errors: ztClass,
    },
    { code: 'expect(el).toHaveClass("zt:sr-only")', errors: ztClass },
    {
      code: 'import { expect as check } from "vitest";\ncheck(el).toHaveClass("zt:sr-only")',
      errors: ztClass,
    },
    {
      code: 'const check = expect;\ncheck(el).toHaveClass("zt:sr-only")',
      errors: ztClass,
    },
    {
      code: 'import expect from "./expect.ts";\nexpect(el).toHaveClass("zt:sr-only")',
      errors: ztClass,
    },
    {
      code: 'import * as expect from "./expect.ts";\nexpect(el).toHaveClass("zt:sr-only")',
      errors: ztClass,
    },
    { code: 'expect(el.classList).toContain("zt:px-3")', errors: ztClass },
    { code: "expect(el.className).toMatch(/zt:text-/)", errors: ztClass },
    {
      code: 'expect(rows.map((el) => el.className)).toEqual(["mod-complex zt:@container"])',
      errors: ztClass,
    },
    {
      code: 'expect(block.querySelector(".zt\\\\:text-destructive")).toBeNull()',
      errors: ztClass,
    },
    {
      code: "const warning = root.querySelector('[class~=\"zt:text-(--text-error)\"]')",
      errors: ztClass,
    },
    {
      code: "obEval(id, `String(p.classList.contains('zt:bg-accent'))`)",
      errors: ztClass,
    },
  ],
});

tester.run("no-markup-assertion", noMarkupAssertion, {
  valid: [
    'if (el.classList.contains("is-active")) el.click()',
    'el.className = "suggestion-item"',
    'expect(el.getAttribute("aria-label")).toBe("Open")',
    'render(<div className="suggestion-item mod-complex" />)',
    'root.querySelector<HTMLElement>(".mod-cta")!.click()',
    'expect(root.querySelector("[data-state=open]")).not.toBeNull()',
    'expect(root.querySelector("button[aria-pressed=true]")).not.toBeNull()',
    'expect(root.querySelectorAll("li")).toHaveLength(2)',
    "expect(root.querySelector(selector)).toBeNull()",
    `const button = root.querySelector<HTMLElement>(".mod-cta")!;
     button.click();
     expect(onSubmit).toHaveBeenCalledOnce();`,
    `const input = root.querySelector<HTMLInputElement>("input.prompt-input")!;
     input.value = "kant";
     input.dispatchEvent(new Event("input"));
     expect(store.query).toBe("kant");`,
    `const items = root.querySelectorAll(".suggestion-item");
     fireEvent.click(items[1]!);
     expect(onChoose).toHaveBeenCalledWith("b");`,
    `const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
     expect(editor.state.doc.toString()).toBe("{{ title }}");`,
    'expect(EditorView.findFromDOM(root.querySelector(".cm-editor")!)?.state.doc.length).toBe(0)',
    'expect(view.contentEl.querySelectorAll(".cm-editor")).toHaveLength(2)',
    'expect(host.querySelector("blockquote .cm-content")?.textContent).toBe("A")',
    'expect(el.querySelector(".suggestion-title > span")?.textContent).toBe("A")',
    'expect(popup.querySelector("button.mod-cta")).not.toBeNull()',
    'expect(container.querySelector(".pane-empty")?.textContent).toBe("None")',
    'expect(container.querySelector(".metadata-container")).toBeNull()',
    'expect(el.querySelector(".setting-item-name")?.textContent).toBe("Folder")',
    'expect(document.querySelectorAll(".popover.hover-popover")).toHaveLength(1)',
    `const button = root.querySelector<HTMLElement>(".mod-cta")!;
     button.click();
     expect(button.textContent).toBe("Saved");`,
    `await vi.waitFor(() =>
       expect(view.dom.querySelector(".cm-underline")?.textContent).toBe("@b"),
     );`,
    ...[
      "expect(el.querySelector(`.${themeHook.citation}`)).toBeNull()",
      "expect(el.querySelector(`span.${themeHook.citation}.${themeHook.citationKey}`)).toBeNull()",
      'expect(el.querySelector("." + themeHook.citation)).toBeNull()',
      "expect(el.classList.contains(themeHook.citationKey)).toBe(true)",
      "expect(el.classList).toContain(themeHook.citationKey)",
      "expect(el.classList).not.toContain(themeHook.citationKey)",
      'import { expect as check } from "vitest";\ncheck(el.classList).toContain(themeHook.citationKey)',
      "expect(el.className).toBe(themeHook.citation)",
      `const HOOK = themeHook.citation;
       expect(el.querySelector(\`.\${HOOK}\`)).toBeNull();
       expect(el.classList.contains(HOOK)).toBe(true);`,
    ].map((code) => ({
      code: `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";\n${code}`,
      filename: kernelTest,
    })),
  ],
  invalid: [
    ...[
      `import { themeHook } from "./theme-hooks.ts";
       expect(el.querySelector(\`.\${themeHook.citation}\`)).toBeNull();`,
      `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
       expect(el.querySelector(\`.\${themeHook.citation}-key\`)).toBeNull();`,
      `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
       expect(el.querySelector(".zt-citation")).toBeNull();`,
      `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
       expect(el.classList.contains("zt-citation")).toBe(true);`,
      `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
       expect(el.classList.contains(themeHook.citation, "is-active")).toBe(true);`,
      `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
       expect(el.classList).toHaveLength(0);`,
      `import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
       let hook = themeHook.citation;
       expect(el.classList.contains(hook)).toBe(true);`,
    ].map((code) => ({
      code,
      filename: kernelTest,
      errors: [{ messageId: "markup" }],
    })),
    ...[
      'expect(el.classList.contains("is-active")).toBe(true)',
      'import { expect as check } from "vitest";\ncheck(el.classList.contains("is-active")).toBe(true)',
      'expect(item.className).toBe("suggestion-item mod-complex")',
      'expect(rows.map((row) => row.className)).toEqual(["mod-complex"])',
      'expect(el.getAttribute("class")).toContain("is-active")',
      'expect(el.classList).toContain("is-active")',
      'expect(root.querySelector(".zt-code-pane")).toBeNull()',
      'expect(root.querySelectorAll("li.is-selected")).toHaveLength(1)',
      'expect(el.closest(`[class~="is-open"]`)).not.toBeNull()',
      'expect(el.matches(".is-active")).toBe(true)',
      'expect(root.querySelector(".tree-item-self")?.textContent).toBe("A")',
      'expect(root.querySelector("." + CODE_PANE_CLASS)).toBeNull()',
      "expect(root.querySelector(`.${CODE_PANE_CLASS}`)).toBeNull()",
      `const pane = root.querySelector(".zt-code-pane");
     expect(pane).toBeNull();`,
      `const names = [...root.querySelectorAll(".suggestion-item")];
     expect(names.map((item) => item.textContent)).toEqual(["A"]);`,
      `const rows = root.querySelectorAll(".tree-item");
     const first = rows[0];
     expect(first?.textContent).toBe("A");`,
      `const classes = el.className;
     expect(classes).toBe("suggestion-item mod-complex");`,
      `const button = root.querySelector<HTMLElement>(".zt-save")!;
     button.click();
     expect(button.textContent).toBe("Saved");`,
      'expect(Array.from(root.querySelectorAll(".row"), (row) => row.textContent)).toEqual(["A"])',
      `await vi.waitFor(() =>
       expect(view.dom.querySelector(".zt-citation-key-unresolved")?.textContent).toBe("@b"),
     );`,
      'expect(host.querySelector("blockquote .zt-annot-draft")).toBeNull()',
      'expect(host.querySelector(".cm-content .zt-citation")).toBeNull()',
      'expect(host.querySelector(".popover.zt-citation-popover")).toBeNull()',
      'expect(el.querySelector(".zt\\\\:hidden")).toBeNull()',
      "expect(el.querySelector(`.${themeHook.templateHover}`)).toBeNull()",
      'expect(el.querySelector(".mod-cta." + STATE)).toBeNull()',
      'expect(load(html).querySelectorAll("span.citation")).toHaveLength(1)',
      'expect(el.classList.contains("mod-cta")).toBe(true)',
      'expect(el.closest(`[class~="cm-editor"]`)).not.toBeNull()',
      `const classes = rows.map((row) => {
       return row.className;
     });
     expect(classes).toEqual(["is-selected"]);`,
    ].map((code) => ({ code, errors: [{ messageId: "markup" }] })),
  ],
});

const scriptsTest = inWorkspace("packages/scripts/lib/probe.test.ts");
const desktopTest = inWorkspace(
  "packages/obsidian-desktop/src/read-source-fallback.test.ts",
);

tester.run("no-source-text", noSourceText, {
  valid: [
    'readFile("./fixtures/source.ts", "utf8")',
    'readFileSync(join(import.meta.dirname, "__fixtures__", "tsconfig.json"))',
    'readFile(new URL("./test-fixtures/config.yml", import.meta.url))',
    'readFileSync("./__snapshots__/output.md")',
    'readFile("./data.json")',
    'readFile("ts")',
    "readFile(runtimePath)",
    'import data from "./data.json"',
    'readFile("/tmp/zotlit/source.ts")',
    'readFile(new URL("file:///tmp/zotlit/source.ts"))',
    'readFile(join(layout.vaultDir, "literatures", "note.md"), "utf8")',
    `const outputDirectory = await createTemporaryDirectory();
     readFile(join(outputDirectory, "catalog.ts"), "utf8");`,
    `const root = await mkdtemp(join(tmpdir(), "zotlit-"));
     readFile(\`\${root}/Literature/Paper.md\`, "utf8");`,
    `const built = await build(import.meta.dirname);
     readFile(join(built, "main.js"), "utf8");`,
    `function read(root: string) { return readFile(join(root, "main.js")); }`,
    `let root = import.meta.dirname;
     readFile(join(root, "view.tsx"));`,
    `const repo = resolve(import.meta.dirname, "../../..");
     readFile(join(repo, ".scratch", "evals", runId, "summary.md"), "utf8");`,
    `const root = await mkdtemp(join(import.meta.dirname, ".scratch/run-"));
     readFile(join(root, "collections.ts"));`,
    `import { getWorkspaceRoot } from "./roots.ts";
     const root = await getWorkspaceRoot(import.meta.dirname);
     readFileSync(join(root, "package.json"), "utf8");`,
    `const name = "view.tsx";
     readFile(join(directory, name));`,
    'readFileSync(new URL("../package.json", import.meta.resolve("jieba-wasm/web")))',
    'readFileSync(require.resolve("jieba-wasm/package.json"))',
    'import style from "./style.css?raw"',
    {
      code: 'import citation from "#defaults/citation.eta?raw"',
      filename: inWorkspace("packages/templates/src/citation.test.ts"),
    },
    {
      code: 'import citation from "@zotlit/templates/defaults/citation.liquid?raw"',
      filename: inWorkspace("packages/templates/src/note-parser.test.ts"),
    },
    {
      code: 'import mark from "@zotlit/brand/zotlit-mark-16.svg?raw"',
      filename: inWorkspace("assets/logo/brand.test.ts"),
    },
  ],
  invalid: [
    'readFile("./source.ts", "utf8")',
    'readFile("README.md")',
    'fs.readFileSync(join(import.meta.dirname, "src", "view.tsx"))',
    'fs.promises.readFile(new URL("../turbo.json", import.meta.url))',
    "readFile(`${import.meta.dirname}/README.md`)",
    'readFile(import.meta.dirname + "/tsconfig.lib.json")',
    'readFile(join(__dirname, "package.json"))',
    'readFile(join(process.cwd(), "package.json"))',
    'readFile(join(dirname(fileURLToPath(import.meta.url)), "style.css"))',
    'readFile(path.resolve(import.meta.dirname, "..", "oxlint.base.ts"))',
    'readFile("./fixtures-not/source.ts")',
    ...["mts", "cts", "js", "mjs", "cjs", "yml", "yaml", "mdx", "css"].map(
      (extension) => `readFile("./file.${extension}")`,
    ),
    `const root = resolve(import.meta.dirname, "../..");
     const manifest = join(root, "package.json");
     readFileSync(manifest, "utf8");`,
    `const name = "view.tsx";
     readFile(join(import.meta.dirname, name));`,
    `const root = (await findRoot()) as string;
     readFile(flag ? join(root, "main.js") : join(import.meta.dirname, "main.ts"));`,
    {
      code: `import { getWorkspaceRoot } from "./package-roots.ts";
       const root = await getWorkspaceRoot(import.meta.dirname);
       readFileSync(join(root, "packages/scripts", "package.json"), "utf8");`,
      filename: scriptsTest,
    },
    {
      code: `import { getPackageRoot } from "@zotlit/scripts/package-roots";
       readFile(join(getPackageRoot(import.meta.filename), "content.config.ts"));`,
      filename: scriptsTest,
    },
    'import source from "./source.ts?raw"',
    'import mark from "./mark.svg?raw"',
    'import defaults from "./zotlit.yaml?raw"',
    {
      code: 'import note from "./defaults/note.eta?raw"',
      filename: scriptsTest,
    },
  ].map((test) => ({
    ...(typeof test === "string" ? { code: test } : test),
    errors: [{ messageId: "sourceText" }],
  })),
});

tester.run("no-internal-mock", noInternalMock, {
  valid: [
    'vi.mock("obsidian")',
    'vi.mock("node:fs")',
    'vi.doMock("fs/promises")',
    'vi.mock("third-party")',
    'vi.spyOn(service, "read")',
    'other.mock("./module")',
    {
      code: 'vi.mock("@zotlit/obsidian-desktop/reflink.ts", async (importOriginal) => ({ ...(await importOriginal()), reflink: vi.fn() }))',
      filename: desktopTest,
    },
    {
      code: 'vi.mock(import("./reflink.ts"))',
      filename: inWorkspace("packages/obsidian-desktop/src/copy.test.ts"),
    },
  ],
  invalid: [
    'vi.mock("./module")',
    'import { vi as mocks } from "vitest";\nmocks.mock("./module")',
    'const mocks = vi;\nmocks.mock("./module")',
    'vi.doMock("../module")',
    'vi.mock("#module")',
    'vi.mock("@zotlit/db")',
    'vi.mock(import("./module"))',
    'vi["doMock"](`#module`)',
    {
      code: 'vi.mock("@zotlit/obsidian-desktop/temp-sweep.ts")',
      filename: desktopTest,
    },
    {
      code: 'vi.mock("./reflink.ts")',
      filename: inWorkspace("packages/zotero-reads/src/desktop/copy.test.ts"),
    },
  ].map((test) => ({
    ...(typeof test === "string" ? { code: test } : test),
    errors: [{ messageId: "internalMock" }],
  })),
});

tester.run("no-eval-capture", noEvalCapture, {
  valid: [
    "readQueryViewUntil(id, ({page}, args) => page.revealQueryView(args.handle), {handle}, {ready: value => value !== null})",
    "obRun(id, ({app}, args) => app.vault.getFileByPath(args.path), {path})",
    "obRunUntil(id, () => document.readyState === 'complete', undefined, {what:'ready'})",
    "type Result = {value: string}; obRun(id, (): Result => ({value:'ok'}))",
    "import type { App } from 'obsidian'; obRun(id, ({app}) => { const typed: App = app; return typed.vault.getName(); })",
    "obRun(id, () => { const inner = () => 1; return inner(); })",
    "const cb = () => document.title; obRun(id, cb)",
    "obRun(id, () => { const listener = function () { return this.value; }; return listener.call({value: 1}); })",
    "obRun(id, () => { class Counter { #value = 1; read() { return this.#value; } } return new Counter().read(); })",
    "obRun(id, function recur(_, n) { return n > 0 ? recur(_, n - 1) : n; }, 2)",
    "async function obRunUntil(id, callback, args) { for (;;) if (await obRun(id, callback, args)) return; }",
    "function readQueryViewUntil(id, callback, args) { return readUntil(async () => obRun(id, callback, args)); }",
    "const look = {}; function install(o: { look: typeof look }) { return o.look; } send(`(${install.toString()})(${JSON.stringify(look)})`)",
    "const stop = function () { return this.gaps; }; client.send('Runtime.callFunctionOn', { functionDeclaration: stop.toString() })",
    "const install = () => globalThis.name; client.send('Runtime.evaluate', { expression: `(${install.toString()})()` })",
  ],
  invalid: [
    ...[
      "const delay = 5; const install = () => setTimeout(() => {}, delay); client.send('Runtime.evaluate', { expression: `(${install.toString()})()` })",
      "const delay = 5; client.send('Runtime.evaluate', { expression: `(${(() => delay).toString()})()` })",
      "const delay = 5; function install() { return delay; } cli(['eval', `code=(${install})()`])",
      "const delay = 5; const install = () => delay; cli(['eval', 'code=(' + String(install) + ')()'])",
    ].map((code) => ({ code, errors: [{ messageId: "capture" }] })),
    ...[
      // no rule checks the callers of these helpers
      "function runTwice(id, callback) { return obRun(id, callback); } const x = 1; runTwice(id, () => x)",
      "const runTwice = (id, callback) => obRun(id, callback)",
      "function obRunUntil(id, callback) { return [1].map((callback) => obRun(id, callback)); }",
      // the callers of a transport are checked on its second argument only
      "function obRunUntil(id, callback, args, ready) { return obRun(id, ready, args); }",
      "function obRunUntil(id, { callback }) { return obRun(id, callback); }",
      "function obRunUntil(id, callback = () => id) { return obRun(id, callback); }",
      "function obRunUntil(id, callback) { callback = () => id; return obRun(id, callback); }",
    ].map((code) => ({ code, errors: [{ messageId: "callback" }] })),
    {
      code: "readQueryViewUntil(id, 'JSON.stringify(1)', {ready: Boolean})",
      errors: [{ messageId: "callback" }],
    },
    {
      code: "const handle = {}; readQueryViewUntil(id, ({page}) => page.revealQueryView(handle), undefined, {ready: Boolean})",
      errors: [{ messageId: "capture" }],
    },
    {
      code: "const path = 'note'; obRun(id, ({app}) => app.vault.getFileByPath(path))",
      errors: [{ messageId: "capture" }],
    },
    {
      code: "import {helper} from './helper'; obRun(id, () => helper())",
      errors: [{ messageId: "capture" }],
    },
    {
      code: "const x = 1; const cb = () => x; obRun(id, cb)",
      errors: [{ messageId: "capture" }],
    },
    {
      code: "const x = 1; obRun(id, () => {const inner = () => x; return inner()})",
      errors: [{ messageId: "capture" }],
    },
    {
      code: "obRun(id, function () { return this.value })",
      errors: [{ messageId: "thisValue" }],
    },
    {
      code: "obRun(id, () => (() => this.value)())",
      errors: [{ messageId: "thisValue" }],
    },
    {
      code: "obRun(id, { callback() {return 1} }.callback)",
      errors: [{ messageId: "callback" }],
    },
  ],
});

tester.run("no-typed-arg-name", noTypedArgName, {
  valid: [
    "obRun(id, ({app}, {attachmentPath}) => app.vault.getFileByPath(attachmentPath), {attachmentPath})",
    "const typedArguments = 1",
  ],
  invalid: [
    {
      code: "obRun(id, ({app}, {__typedArg0}) => app.vault.getFileByPath(__typedArg0), {__typedArg0: path})",
      errors: [
        { messageId: "placeholder" },
        { messageId: "placeholder" },
        { messageId: "placeholder" },
        { messageId: "placeholder" },
      ],
    },
  ],
});

tester.run("no-poll-adapter", noPollAdapter, {
  valid: [
    "await obRunUntil(id, () => true, undefined, {what: 'ready'})",
    "promise.then(() => true)",
    "promise.then((value) => value, () => false)",
    "promise.then(() => false, () => true)",
    "promise.then(() => 1, () => 0)",
  ],
  invalid: [
    {
      code: "const done = await obRunUntil(id, cb, undefined, {what: 'x'}).then(() => true, () => false)",
      errors: [{ messageId: "adapter" }],
    },
    {
      code: "const done = poll().then(\n() => true,\n() => false,\n)",
      errors: [{ messageId: "adapter" }],
    },
  ],
});

tester.run("no-poll-wrapper", noPollWrapper, {
  valid: [
    "await obRunUntil(id, cb, undefined, {what: 'x', tries: 80})",
    "const finds = (query) => obRunUntil(id, cb, {query}, {what: 'x'})",
    "(() => { const value = obRunUntil(id, cb, undefined, {what: 'x'}); return value })()",
    "(() => other())()",
  ],
  invalid: [
    {
      code: "((options) => obRunUntil(id, cb, undefined, {ready: (v) => v === options.expected, what: 'x'}))({expected: 'true'})",
      errors: [{ messageId: "wrapper" }],
    },
    {
      code: "check(((options) => obRunUntil(id, cb, undefined, {what: 'x'}).then(() => true, () => false))({expected: 'true'}))",
      errors: [{ messageId: "wrapper" }],
    },
    {
      code: "(async () => await readQueryViewUntil(id, cb, args, {what: 'x'}))()",
      errors: [{ messageId: "wrapper" }],
    },
  ],
});

tester.run("no-generated-poll-label", noGeneratedPollLabel, {
  valid: [
    "obRunUntil(id, cb, undefined, {what: 'the card in the note embed'})",
    "const file = {name: 'paired-run.e2e.ts:12'}",
    "obRunUntil(id, cb, undefined, {what: 'section 1.2: the title'})",
  ],
  invalid: [
    {
      code: "obRunUntil(id, cb, undefined, {what: 'annotation-drag.ts:34'})",
      errors: [{ messageId: "label" }],
    },
    {
      code: "obRunUntil(id, cb, undefined, {what: 'paired-run.e2e.ts:6683', tries: 2})",
      errors: [{ messageId: "label" }],
    },
  ],
});

tester.run("no-raw-menu-item", noRawMenuItem, {
  valid: [
    "(await page.menu('More options')).press(label)",
    "document.querySelectorAll('.menu').length",
    'document.querySelector(\'[role="menu"] [data-chooser-page-menu-item="default"]\')',
    'document.querySelector(`[data-chooser-page-menu-item="${hook}"]`)',
    ...["page-helpers.ts", "walk/locator.ts"].map((owner) => ({
      code: "el.querySelectorAll('.menu-item')",
      filename: join(import.meta.dirname, "../e2e/src", owner),
    })),
  ],
  invalid: [
    "document.querySelectorAll('.menu .menu-item')",
    "title.closest('.menu-item')",
    "el.matches('.menu-item.is-disabled')",
    "const ROW = '.menu-item-title'; document.querySelector(ROW)",
    "document.querySelector(`${menu} .menu-item`)",
    "document.querySelector(menu + ' > .menu-item')",
    "document.querySelector('[class~=menu-item]')",
    "document.getElementsByClassName('menu-item')",
    "el.classList.contains('menu-item')",
  ].map((code) => ({
    code,
    filename: join(import.meta.dirname, "../e2e/src/reader-gestures.ts"),
    errors: [{ messageId: "menuItem" }],
  })),
});

tester.run("no-press-before-stands", noPressBeforeStands, {
  valid: [
    `obRun(id, async ({ app, page }) => {
      const leaf = app.workspace.getRightLeaf(false)!;
      await app.workspace.revealLeaf(leaf);
      const button = await page.stands(() => leaf.view.containerEl.querySelector("button"), "the button");
      page.press(button, "the button");
      page.press(button, "the button again");
    })`,
    `obRun(id, async ({ app, page }) => {
      const leaf = app.workspace.getRightLeaf(false)!;
      await leaf.setViewState({ type: "x" });
      input.click(await page.stands(leaf.view.containerEl, "the view"));
    })`,
    `obRun(id, async ({ app, page }) => {
      const leaf = app.workspace.getLeaf("tab");
      await app.workspace.revealLeaf(leaf);
      page.press(leaf.view.containerEl, "the view");
    })`,
    `obRun(id, async ({ app, page }) => {
      await app.workspace.revealLeaf(app.workspace.getRightLeaf(false)!);
      await input.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
    })`,
    `obRun(id, async ({ app, page }) => {
      page.press(el, "before");
      await app.workspace.revealLeaf(app.workspace.getLeftLeaf(false)!);
    })`,
    `const leaf = app.workspace.getRightLeaf(false)!;
    await app.workspace.revealLeaf(leaf);
    el.click();`,
    `obRun(id, async ({ app, page }) => {
      const leaf = await app.workspace.ensureSideLeaf("outline", "right", { reveal: false });
      page.press(leaf.view.containerEl, "the view");
    })`,
  ],
  invalid: [
    `obRun(id, async ({ app, page }) => {
      const leaf = app.workspace.getRightLeaf(false)!;
      await app.workspace.revealLeaf(leaf);
      page.press(leaf.view.containerEl.querySelector("button"), "the button");
    })`,
    `obRun(id, async ({ app, page }) => {
      const leaf = await app.workspace.ensureSideLeaf("outline", "right", { active: true, reveal: true });
      page.press(leaf.view.containerEl.querySelector("button"), "the button");
    })`,
    `obRunUntil(id, async ({ app }) => {
      const sidebar = cleanup.adopt(app.workspace.getRightLeaf(false)!, (leaf) => leaf.detach());
      await sidebar.setViewState({ type: "zotero-annotation-view" });
      const menu = await page.menu("the card menu", () => more.click());
    }, undefined, { what: "x" })`,
    `obRun(id, async ({ app }) => {
      await app.workspace.revealLeaf(app.workspace.getLeftLeaf(false)!);
      link.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    })`,
    `obRun(id, async ({ app, page }) => {
      const leaf = await app.workspace.getRightLeaf(true);
      await leaf.setViewState({ type: "x" });
      await page.trusted(window).click(el);
      await page.stands(el, "too late");
    })`,
    `obRun(id, async ({ app, page }) => {
      const leaf = app.workspace.getRightLeaf(false)!;
      await app.workspace.revealLeaf(leaf);
      page.tap(10, 10);
    })`,
    `obRun(id, async ({ app }) => {
      await app.workspace.revealLeaf(app.workspace.getRightLeaf(false)!);
      const box = card.getBoundingClientRect();
      await input.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.left, y: box.top });
    })`,
  ].map((code) => ({ code, errors: [{ messageId: "press" }] })),
});

tester.run("no-fixed-wait", noFixedWait, {
  valid: [
    'it("reads", async () => { await read(); })',
    'it("polls", async () => { await vi.waitFor(() => expect(count).toBe(2)); })',
    'it("polls", async () => { while (!done) await new Promise((r) => setTimeout(r, 5)); })',
    'it("polls", async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setImmediate(r)); if (done()) return; } })',
    'it("fakes", async () => { const fake = { open: async () => { await new Promise((r) => setTimeout(r, 50)); } }; await check(fake); })',
    'it("fakes", async () => { await queue.render(async () => { await Promise.resolve(); }); })',
    'vi.useFakeTimers(); it("waits", async () => { await new Promise((r) => setTimeout(r, 20)); })',
    'it("waits", async () => { const ready = Promise.withResolvers(); emitter.on("x", ready.resolve); await ready.promise; })',
    'it("yields once", async () => { render(); await Promise.resolve(); render(); })',
    'const fakeFetch = () => { const fetch = async (url) => { await new Promise((r) => setImmediate(r)); return send(url); }; return fetch; }; it("syncs", async () => { await sync(fakeFetch()); })',
    'it("waits for the next second", async () => { const next = Math.ceil(Date.now() / 1000) * 1000; while (Date.now() < next) await delay(next - Date.now()); })',
    'import { delay } from "./retry.ts"; it("retries", async () => { await delay(retryable); })',
    'import { $ } from "zx"; it("runs", async () => { await $`ls`; })',
    'it("advances", async () => { await clock.sleep(d); })',
    'const sleep = (ms) => clock.advance(ms); it("advances", async () => { await sleep(50); })',
    'it("paints", async () => { open(); await new Promise((r) => requestAnimationFrame(r)); read(); })',
    "function frame() { return new Promise((resolve) => requestAnimationFrame(() => resolve())); } export async function trial() { open(); await frame(); return read(); }",
    "obRun(id, async ({ page }) => { open(); await new Promise((r) => win.requestAnimationFrame(r)); return read(); })",
    'obRun(id, async ({ page }) => { open(); await page.until("open", () => read()); return read(); })',
    'obRun(id, async ({ page }) => { await page.observeFor(350, "the hover delay"); return read(); })',
    "obRun(id, async () => { await view.render(async () => { await new Promise((r) => setTimeout(r, 50)); }); })",
  ],
  invalid: [
    // A docs site journey waited a fixed 300 ms for a chip.
    'test("shows", async ({ page }) => { await page.waitForTimeout(300); })',
    'it("sleeps", async () => { await new Promise((resolve) => setTimeout(resolve, 20)); })',
    'it("sleeps", async () => { await new Promise((resolve) => { activeWindow.setTimeout(resolve, 20); }); })',
    'test("flushes", async () => { await Promise.resolve(); await Promise.resolve(); })',
    'const flush = () => new Promise((r) => setTimeout(r, 0)); it("flushes", async () => { await flush(); })',
    'function tick() { return new Promise((r) => setImmediate(r)); } it("flushes", async () => { await tick(); })',
    "async function settled(p) { let done = false; void p.then(() => { done = true; }); await Promise.resolve(); await Promise.resolve(); return done; }",
    'import { setTimeout as delay } from "node:timers/promises"; it("sleeps", async () => { await delay(100); })',
    'import { scheduler } from "timers/promises"; beforeEach(async () => { await scheduler.wait(100); })',
    'it("flushes", async () => { for (let i = 0; i < 3; i++) await Promise.resolve(); })',
    'it.each([1, 2])("sleeps %i", async () => { await new Promise((r) => queueMicrotask(r)); })',
    'describe("x", () => { const settle = async () => { await new Promise((r) => setTimeout(r, 20)); }; it("settles", async () => { await settle(); }); })',
    'import { delay } from "@zotlit/shared/async"; it("waits", async () => { await delay(50); })',
    'import { delay as wait } from "@zotlit/shared/async"; afterEach(async () => { await wait(50); })',
    'import { sleep } from "zx"; it("waits", async () => { await sleep(50); })',
    'import { pause } from "#test/reader.ts"; it("waits", async () => { await pause(300); })',
    'it("waits", async () => { await sleep(50); })',
    'it("waits", async () => { await activeWindow.sleep(50); })',
    'it("waits", async () => { await window.sleep(50); })',
    'it("paints", async () => { await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => requestAnimationFrame(r)); })',
    'it("paints", async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })',
    'const frame = () => new Promise((r) => requestAnimationFrame(r)); it("paints", async () => { for (let i = 0; i < 10; i++) await frame(); })',
    "export async function trial() { open(); await pause(300); return read(); } function pause(ms) { return new Promise((r) => setTimeout(r, ms)); }",
    "obRun(id, async () => { open(); await new Promise((r) => setTimeout(r, 300)); return read(); })",
    'obRunUntil(id, async () => { await new Promise((r) => activeWindow.setTimeout(r, 300)); return read(); }, undefined, { what: "read" })',
    "readQueryViewUntil(id, async () => { const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); await settle(); return read(); })",
  ].map((code) => ({ code, errors: [{ messageId: "wait" }] })),
});

tester.run("no-raw-window-focus", noRawWindowFocus, {
  valid: [
    "await page.activateLeafWindow(leaf)",
    "await page.activateMainWindow()",
    "editor.focus()",
    "const input = win.document.querySelector('input'); input.focus()",
    "view.contentEl.focus()",
  ],
  invalid: [
    "window.focus()",
    "activeWindow.focus()",
    "view.contentEl.win.focus()",
    "(leaf.view as ItemView).contentEl.win!.focus()",
    "el.ownerDocument.defaultView?.focus()",
    "leaf.getContainer().focus()",
    "app.workspace.rootSplit.focus()",
    "app.setting.getPopoutWindow()?.focus()",
    "const { win } = view.containerEl; win.focus()",
    "const target = view.containerEl.win; target.focus()",
    "const container = leaf.getContainer(); container['focus']()",
    "(leaf.view.containerEl.win as Window & { electronWindow: BrowserWindow }).electronWindow.focus()",
    "remote.getCurrentWindow().focus()",
    "remote.getCurrentWebContents().focus()",
    "const contents = (el.win as Window & { electronWindow: BrowserWindow }).electronWindow.webContents; contents.focus()",
  ].map((code) => ({ code, errors: [{ messageId: "windowFocus" }] })),
});

tester.run("no-string-transport", noStringTransport, {
  valid: [
    "String(count)",
    "String(value.toFixed(2))",
    "obRunUntil(id, cb, undefined, {what: 'x', ready: (value) => value === true})",
    "obRunUntil(id, () => el.getAttribute('aria-pressed'), undefined, {what: 'x', ready: (value) => value === 'false'})",
    "obRunUntil(id, cb, undefined, {what: 'x', ready: (value) => value === expected})",
    "expect(button.getAttribute('aria-pressed')).toBe('true')",
    "const open = el.ariaExpanded === 'true'",
  ],
  invalid: [
    { code: "String(String(flag))", errors: [{ messageId: "nested" }] },
    {
      code: "(() => String(String(!!el)))()",
      errors: [{ messageId: "nested" }],
    },
    {
      code: "obRunUntil(id, () => { return row ? 'true' : 'false' }, undefined, {what: 'x', ready: (value) => value === 'true'})",
      errors: [{ messageId: "boolean" }],
    },
    {
      code: "obRunUntil(id, () => { if (!row) return 'false'; return 'true' }, undefined, {ready: (value) => 'false' === value, what: 'x'})",
      errors: [{ messageId: "boolean" }],
    },
    {
      code: "obRunUntil(id, ({app}) => app.vault.adapter.exists(path).then(String), undefined, {what: 'x', ready: (value) => value === 'true'})",
      errors: [{ messageId: "boolean" }],
    },
  ],
});

tester.run("no-test-output", noTestOutput, {
  valid: [
    "onTestFailed(() => process.stdout.write(JSON.stringify(report)))",
    "onTestFailed(() => { console.log(report); })",
    'import { onTestFailed as onFail } from "vitest";\nonFail(() => { console.log(report); })',
    "stream.write(text)",
    "vi.spyOn(console, 'error')",
    "logger.info('x')",
  ],
  invalid: [
    {
      code: "process.stdout.write(JSON.stringify(report, null, 2))",
      errors: [{ messageId: "testOutput" }],
    },
    {
      code: "process.stderr.write(text)",
      errors: [{ messageId: "testOutput" }],
    },
    {
      code: "console.log(JSON.stringify(report))",
      errors: [{ messageId: "testOutput" }],
    },
    {
      code: "console.error(error)",
      errors: [{ messageId: "testOutput" }],
    },
  ],
});

tester.run("no-mutation-observer", noMutationObserver, {
  valid: [
    'const sample = "new MutationObserver(changed)"',
    "new ResizeObserver(() => {})",
  ],
  invalid: [
    {
      code: "new MutationObserver(() => {})",
      errors: [{ messageId: "mutationObserver" }],
    },
    {
      code: "new window.MutationObserver(cb)",
      errors: [{ messageId: "mutationObserver" }],
    },
    {
      code: "new globalThis.MutationObserver(cb)",
      errors: [{ messageId: "mutationObserver" }],
    },
  ],
});

tester.run("no-mounted-view-test", noMountedViewTest, {
  valid: [
    {
      code: 'import { createRoot } from "react-dom/client";',
      filename: "packages/ui/src/button.test.tsx",
    },
    {
      code: 'import { act } from "preact/test-utils";',
      filename: "packages/obsidian-kit/src/components/chooser.test.tsx",
    },
    {
      code: 'import { describe, expect, it } from "vitest";',
      filename: "packages/citations/src/desktop/references/model.test.ts",
    },
  ],
  invalid: [
    {
      code: 'import { createRoot } from "react-dom/client";',
      filename: "packages/annotations/src/desktop/annot-view/AnnotView.test.ts",
      errors: [{ messageId: "mountedView" }],
    },
    // An account page test rendered its pages to an HTML string and matched their text.
    {
      code: 'import { renderToStaticMarkup } from "react-dom/server";',
      filename: "apps/account/test/recovery-render.test.ts",
      errors: [{ messageId: "mountedView" }],
    },
    {
      code: 'import { render } from "preact-render-to-string";',
      filename: "packages/notes/src/render.test.ts",
      errors: [{ messageId: "mountedView" }],
    },
    {
      code: 'import { act } from "preact/test-utils";',
      filename: "packages/query-views/src/desktop/query-view/view.test.ts",
      errors: [{ messageId: "mountedView" }],
    },
    {
      code: 'import { h, render } from "preact";',
      filename:
        "packages/template-workbench/src/desktop/view/preview/markdown.test.ts",
      errors: [{ messageId: "mountedView" }],
    },
    {
      code: 'import { render } from "@testing-library/react";',
      filename: "packages/library-view/src/desktop/welcome/Welcome.test.ts",
      errors: [{ messageId: "mountedView" }],
    },
    {
      code: 'const dom = await import("react-dom/client");',
      filename: "apps/obsidian/src/services/citations/__fixtures__/view.ts",
      errors: [{ messageId: "mountedView" }],
    },
  ],
});

const inRepo = (path: string) => join(import.meta.dirname, "../..", path);
const stopTest = inRepo("packages/item-query/src/query-stop.test.ts");
const itemQueryImport =
  'import { deadlineStop, ItemQueryStop } from "./index.ts";\n';
const read = [{ messageId: "read" }];
const ignoreRepoBaselines = [{ baseline: {} }];

tester.run("no-real-clock", noRealClock, {
  valid: [
    'const performance = { now: () => 5 }; it("reads", () => { expect(performance.now()).toBe(5); });',
    'it("counts", () => { const clock = { now: () => tick++ }; expect(run(clock)).toBe(3); });',
    'import { Effect, TestClock } from "effect"; it.effect("waits", () => Effect.gen(function* () { yield* TestClock.adjust("1 second"); }));',
    'vi.useFakeTimers(); it("times", () => { const at = performance.now(); vi.advanceTimersByTime(10); expect(performance.now() - at).toBe(10); });',
    'vi.spyOn(Temporal.Now, "instant").mockReturnValue(at); it("stamps", () => { expect(stamp(Temporal.Now.instant())).toBe(1); });',
    "const zone = Temporal.Now.timeZoneId();",
    'const at = new Date("2026-12-19");',
    {
      code: `${itemQueryImport}const stop = deadlineStop(1_000, () => now++);`,
      filename: stopTest,
      options: ignoreRepoBaselines,
    },
    {
      code: "const deadlineStop = (ms) => ms; const stop = deadlineStop(2_000);",
      filename: stopTest,
      options: ignoreRepoBaselines,
    },
    {
      code: "// real-clock: measures the speed of the PDF worker, until 2999-12-31, approved by Aiden\nconst at = performance.now();",
    },
    {
      code: "const at = performance.now(); // real-clock: reads the start of the run, until 2999-12-31, approved by Aiden",
    },
    {
      code: "const started = performance.now();\nconst ms = performance.now() - started;",
      filename: inRepo(
        "packages/zotero-reads/src/desktop/clone-measure.test.ts",
      ),
      options: [
        {
          baseline: {
            "packages/zotero-reads/src/desktop/clone-measure.test.ts": 2,
          },
        },
      ],
    },
  ],
  invalid: [
    {
      code: `${itemQueryImport}it("compares texts with long runs of marks before its deadline", async () => {
  const marks = \`key.replace(/.+/, "\\u{300}\\u{316}").repeat(10000).repeat(2)\`;
  const ended = await query(\`("A" + \${marks}) > ("a" + \${marks})\`, () =>
    deadlineStop(2_000),
  );
});`,
      filename: stopTest,
      options: ignoreRepoBaselines,
      errors: read,
    },
    {
      code: `const clock = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) * 1000;
};`,
      filename: inRepo("packages/item-query/src/cost-search.test.ts"),
      options: ignoreRepoBaselines,
      errors: read,
    },
    { code: "const at = performance.now();", errors: read },
    { code: "const at = globalThis.performance.now();", errors: read },
    {
      code: 'import { performance } from "node:perf_hooks"; const at = performance.now();',
      errors: read,
    },
    {
      code: 'import process from "node:process"; const at = process.hrtime.bigint();',
      errors: read,
    },
    { code: "const used = process.cpuUsage();", errors: read },
    { code: "const at = Temporal.Now.instant();", errors: read },
    { code: "const at = Date.now();", errors: read },
    { code: "const at = new Date();", errors: read },
    {
      code: "const clock = { now: () => performance.now() };",
      errors: read,
    },
    {
      code: 'vi.spyOn(performance, "now"); const at = Temporal.Now.instant();',
      errors: read,
    },
    {
      code: `import { deadlineStop } from "@zotlit/item-query";\nconst stop = deadlineStop(30_000);`,
      errors: read,
    },
    {
      code: "const started = performance.now();\nconst ms = performance.now() - started;\nconst again = performance.now();",
      filename: inRepo(
        "packages/zotero-reads/src/desktop/clone-measure.test.ts",
      ),
      options: [
        {
          baseline: {
            "packages/zotero-reads/src/desktop/clone-measure.test.ts": 2,
          },
        },
      ],
      errors: [read[0]!, read[0]!, read[0]!],
    },
    {
      code: "const started = performance.now();",
      filename: inRepo(
        "packages/zotero-reads/src/desktop/clone-measure.test.ts",
      ),
      options: [
        {
          baseline: {
            "packages/zotero-reads/src/desktop/clone-measure.test.ts": 2,
          },
        },
      ],
      errors: [{ messageId: "stale" }],
    },
    {
      code: "const at = 1;",
      filename: inRepo(
        "packages/zotero-reads/src/desktop/clone-measure.test.ts",
      ),
      options: [
        {
          baseline: {
            "packages/zotero-reads/src/desktop/clone-measure.test.ts": 2,
          },
        },
      ],
      errors: [{ messageId: "stale" }],
    },
    {
      code: "// real-clock: measures the speed of the PDF worker, until 2026-01-31, approved by Aiden\nconst at = performance.now();",
      errors: [{ messageId: "expired" }],
    },
    {
      code: "// real-clock: measures the speed of the PDF worker, until 2999-12-31\nconst at = performance.now();",
      errors: [{ messageId: "exception" }],
    },
    {
      code: "// real-clock: until 2999-02-30, approved by Aiden\nconst at = performance.now();",
      errors: [{ messageId: "exception" }],
    },
  ],
});

const surface = [{ messageId: "surface" }];
const messages = 'import * as m from "@zotlit/plugin-messages/messages.ts";\n';
const paraglide = 'import { m } from "#paraglide/messages.js";\n';
const server = 'import { renderToStaticMarkup } from "react-dom/server";\n';

tester.run("no-ui-surface-assertion", noUiSurfaceAssertion, {
  valid: [
    'expect(state._tag).toBe("Open");',
    "expect(note.frontmatter.title).toBe(item.title);",
    'expect(await readFile(notePath, "utf8")).toContain("# Title");',
    'expect(res.status).toBe(200); expect(res.headers.get("location")).toBe("/account");',
    `${messages}await page.getByRole("button", { name: m.consent_allow() }).click();`,
    `${messages}await expect(page.getByRole("button", { name: m.consent_allow() })).toBeVisible();`,
    `${messages}const button = items.find((each) => each.textContent === m.menu_delete()); button.click(); expect(deleted).toBe(true);`,
    `${messages}const label = m.menu_delete(); menu.click(label);`,
    'import * as m from "./math.ts"; expect(m.add(1, 2)).toBe(3);',
    'el.textContent = "x"; expect(onChange).toHaveBeenCalledWith("x");',
    'await page.getByText("Sign in").click(); await expect(page).toHaveURL(/account/);',
    'expect(await locator.getAttribute("href")).toBe("/files");',
    'await expect(locator).toHaveAttribute("aria-disabled", "true");',
    'const textContent = () => "x"; expect(other()).toBe(1);',
    // The paragraph style of an exported .docx file and a CSL style id are data, not CSS.
    'expect(paragraphs.find((p) => p.style === "BlockText")).toBeDefined();',
    'expect(dialog.style.getValue()).toBe("apa");',
    'expect(settings.citation.style).toBe("chicago");',
    'const drag = () => obRun(async ({ page }) => { const list = page.el; if (wide) Object.assign(list.style, { width: "1px" }); return 1; }); it("drags", async () => { expect(await drag()).toBe(1); });',
    'it("waits", async () => { await until(() => card.offsetHeight === height); expect(state).toBe("done"); });',
  ],
  invalid: [
    // An account page test matched each rendered warning against the message catalog.
    {
      code: `${paraglide}${server}const html = renderToStaticMarkup(view);
expect(html.includes(m.open_obsidian_hint_next())).toBe(true);`,
      errors: [...surface, ...surface],
    },
    // An account page machine test checked the text of a refusal, in place of its kind.
    {
      code: `${paraglide}expect(text(down)).toBe(m.refusal_unavailable_at({ at }));`,
      errors: surface,
    },
    // annot-view/actions.test.ts checked the title of the last menu entry.
    {
      code: `${messages}expect(titles.at(-1)).toBe(m.annot_view_menu_delete());`,
      errors: surface,
    },
    // notes batch/modal/shell.test.ts checked the label of a rendered button.
    {
      code: `${messages}expect(liveButton.textContent).toBe(m.profile_switch_recovery());`,
      errors: [...surface, ...surface],
    },
    {
      code: 'const text = el.innerText; expect(text).toBe("Enter a profile name");',
      errors: surface,
    },
    {
      code: 'const labels = rows.map((row) => row.textContent); expect(labels).toEqual(["A", "B"]);',
      errors: surface,
    },
    // A docs site test checked the classes of a rendered link.
    {
      code: `${server}const html = renderToStaticMarkup(h(Link, { href }));
expect(html).toMatch(/underline/);`,
      errors: surface,
    },
    {
      code: 'expect(el.className).toContain("is-active");',
      errors: surface,
    },
    {
      code: 'expect(el.style.display).toBe("none");',
      errors: surface,
    },
    {
      code: 'expect(el.style.getPropertyValue("--gap")).toBe("4px");',
      errors: surface,
    },
    {
      code: 'expect(getComputedStyle(el).display).toBe("none");',
      errors: surface,
    },
    {
      code: 'await expect(page.getByText("Saved")).toBeVisible();',
      errors: surface,
    },
    {
      code: 'await expect(page.locator("h1")).toHaveText("Payment not found");',
      errors: surface,
    },
    {
      code: 'await expect(page.locator(".row")).toContainText("Zotero");',
      errors: surface,
    },
    {
      code: "await expect(button).toHaveClass(/primary/);",
      errors: surface,
    },
    {
      code: 'await expect(button).toHaveCSS("color", "red");',
      errors: surface,
    },
    {
      code: 'await expect(button).toHaveAttribute("class", "a b");',
      errors: surface,
    },
    {
      code: 'expect(await button.getAttribute("style")).toBe("");',
      errors: surface,
    },
    // A docs site journey checked the place of the caret on the screen.
    {
      code: "const box = await caret.boundingBox(); expect(box.y).toBeLessThan(400);",
      errors: surface,
    },
    {
      code: "expect(el.getBoundingClientRect().top).toBe(0);",
      errors: surface,
    },
    {
      code: "await expect(page).toHaveScreenshot();",
      errors: surface,
    },
    {
      code: 'expect(await page.locator("p").allTextContents()).toEqual(["x"]);',
      errors: surface,
    },
    {
      code: "const width = el.offsetWidth; expect(width).toBe(10);",
      errors: surface,
    },
    {
      code: 'expect(rows.some((row) => row.textContent === "Delete")).toBe(true);',
      errors: surface,
    },
    {
      code: 'const read = () => obRun(({ page }) => { const row = page.row; return { shown: getComputedStyle(row).display !== "none" }; }); it("reads", async () => { expect(await read()).toEqual({ shown: true }); });',
      errors: surface,
    },
  ],
});

tester.run("no-ui-surface-assertion baseline", noUiSurfaceAssertion, {
  valid: [
    {
      code: 'expect(el.textContent).toBe("x");',
      filename: inRepo("packages/notes/src/view.test.ts"),
      options: [{ baseline: { "packages/notes/src/view.test.ts": 1 } }],
    },
  ],
  invalid: [
    {
      code: 'expect(el.textContent).toBe("x"); expect(el.innerText).toBe("y");',
      filename: inRepo("packages/notes/src/view.test.ts"),
      options: [{ baseline: { "packages/notes/src/view.test.ts": 1 } }],
      errors: [...surface, ...surface],
    },
    {
      code: "expect(state).toBe(1);",
      filename: inRepo("packages/notes/src/view.test.ts"),
      options: [{ baseline: { "packages/notes/src/view.test.ts": 1 } }],
      errors: [{ messageId: "stale" }],
    },
  ],
});

const journey = inRepo("packages/e2e/journeys/chip.spec.ts");
const journeyBaseline = [
  { baseline: { "packages/e2e/journeys/chip.spec.ts": 1 } },
];

tester.run("no-fixed-wait baseline", noFixedWait, {
  valid: [
    {
      code: 'test("shows", async ({ page }) => { await page.waitForTimeout(300); })',
      filename: journey,
      options: journeyBaseline,
    },
  ],
  invalid: [
    {
      code: 'test("shows", async ({ page }) => { await page.waitForTimeout(300); await page.waitForTimeout(300); })',
      filename: journey,
      options: journeyBaseline,
      errors: [{ messageId: "wait" }, { messageId: "wait" }],
    },
    {
      code: 'test("shows", async ({ page }) => { await chip.waitFor(); })',
      filename: journey,
      options: journeyBaseline,
      errors: [{ messageId: "stale" }],
    },
  ],
});

const viewTest = inRepo("packages/notes/src/view.test.ts");
const viewBaseline = [{ baseline: { "packages/notes/src/view.test.ts": 1 } }];

tester.run("no-mounted-view-test baseline", noMountedViewTest, {
  valid: [
    {
      code: 'import { renderToString } from "react-dom/server";',
      filename: viewTest,
      options: viewBaseline,
    },
  ],
  invalid: [
    {
      code: 'import { renderToString } from "react-dom/server"; import { render } from "@testing-library/react";',
      filename: viewTest,
      options: viewBaseline,
      errors: [{ messageId: "mountedView" }, { messageId: "mountedView" }],
    },
    {
      code: 'import { describe } from "vitest";',
      filename: viewTest,
      options: viewBaseline,
      errors: [{ messageId: "stale" }],
    },
  ],
});
