import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import {
  checkBundle,
  checkFloorLoad,
  checkFreeGlobals,
  checkLoadedBuiltins,
  checkModuleLevelRequires,
  checkRequires,
  checkBundleRuntime,
  checkResetLayer,
  checkSelectors,
  checkStyleSources,
  checkUtilityPrefix,
  bundleFile,
  readSelectors,
  STYLESHEET_ENTRIES,
} from "./bundle-gate.ts";
import { RUNTIMES } from "./runtime-table.ts";
import { OBSIDIAN_MODULE_ONLY, PUBLISHED_PLUGINS } from "./shell/plugins.ts";
import { bundledPlugin, containerPlugin } from "./shell/profiles.ts";

const scratch = await mkdtemp(join(tmpdir(), "zt-bundle-gate-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

async function app(
  name: string,
  packageJson: object,
  dist: Record<string, string | Uint8Array>,
) {
  const dir = join(scratch, name);
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify(packageJson));
  for (const [file, content] of Object.entries(dist)) {
    await writeFile(join(dir, "dist", file), content);
  }
  return dir;
}

describe("checkBundle", () => {
  it("fails a release bundle that holds the Mobile Fixture setup or API address override", async () => {
    const dir = await app(
      "bundled",
      {},
      {
        "main.js":
          'const k = "zotlit-zotero-web-api-url"; const f = "mobile-fixture-setup.json";',
        "styles.css": "",
      },
    );
    const report = await checkBundle(
      "bundled",
      {
        profile: bundledPlugin(),
        runtime: OBSIDIAN_MODULE_ONLY,
        developmentOnly: PUBLISHED_PLUGINS.desktop.developmentOnly,
      },
      dir,
    );
    expect(report.failures).toEqual([
      'main.js holds "mobile-fixture-setup.json", which only a development build may hold',
      'main.js holds "zotlit-zotero-web-api-url", which only a development build may hold',
    ]);
  });

  it("reports the sizes of a bundled plugin and holds it to its runtime's modules", async () => {
    const dir = await app(
      "bundled",
      {},
      {
        "main.js": 'require("obsidian"); require("node:fs");',
        "styles.css": ".a{color:red}",
      },
    );
    const report = await checkBundle(
      "bundled",
      {
        profile: bundledPlugin(),
        runtime: OBSIDIAN_MODULE_ONLY,
      },
      dir,
    );
    expect(report.lines).toEqual([
      "main.js 40 B",
      "styles.css 13 B",
      "main.js loads 1 of its 1 Node built-ins while it loads",
    ]);
    expect(report.failures).toEqual([
      'main.js requires "node:fs", which the obsidian module alone does not give',
      'main.js loads "node:fs" while it loads: read the module through the lazy getter of lazyBuiltins (packages/scripts/lib/shell/templates/scripts/build.mjs), at its first use',
    ]);
  });

  it("reads a container's Pack Entries back as the pins of its package.json, with no stylesheet", async () => {
    const bytes = new TextEncoder().encode("\0asm alpha");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const main = await writePack({
      entries: [
        {
          name: "alpha",
          bytes: new Uint8Array(bytes),
          sha256,
          upstreamVersion: "1.0.0",
        },
      ],
    });
    const dir = await app(
      "container",
      { packEntries: { alpha: { version: "1.0.0", sha256 } } },
      { "main.js": main },
    );
    const report = await checkBundle(
      "container",
      {
        profile: containerPlugin(parsePackPins),
        runtime: OBSIDIAN_MODULE_ONLY,
      },
      dir,
    );
    expect(report.failures).toEqual([]);
    expect(report.lines.at(-1)).toBe("alpha 10 B, read back as its pin");
  });

  it("fails a container whose main.js is no pack", async () => {
    const dir = await app(
      "no-pack",
      { packEntries: {} },
      { "main.js": "module.exports = class {};" },
    );
    const report = await checkBundle(
      "no-pack",
      {
        profile: containerPlugin(parsePackPins),
        runtime: OBSIDIAN_MODULE_ONLY,
      },
      dir,
    );
    expect(report.failures).toEqual([
      "main.js does not start with a pack index",
    ]);
  });
});

describe("checkSelectors", () => {
  const fixture = (name: string) =>
    readFile(join(import.meta.dirname, "__fixtures__/selectors", name), "utf8");
  const rules = async (name: string) =>
    (await fixture(name)).trim().split("\n");
  const ROOT_ANCHOR =
    'styles.css holds ":has()" before a combinator on an element that can be html or body';
  const OPEN_SUBJECT =
    'styles.css holds ":has()" before a combinator and ends with no class, id or attribute on its right';
  const NESTED_ANCHOR =
    'styles.css holds ":has()" before a combinator inside ":is()", ":where()" or ":not()"';
  const OPEN_ARGUMENT =
    'styles.css holds an attribute, ":not()", "*" or an element name inside ":has()"';
  const UNREADABLE =
    'styles.css holds a rule with ":has()" that lightningcss reads with a warning';

  it("fails the selector that Tailwind compiled the group-has variant of the Annotation View card to", async () => {
    expect(
      checkSelectors("styles.css", await fixture("group-has.css")),
    ).toEqual([
      expect.stringMatching(
        /^styles\.css holds ":has\(\)" before a combinator and ends with no class, id or attribute on its right, in "\.zt.+group-has-.+:is\(:where\(.+\):has\(:focus-visible:not\(\.cm-content\)\) \*\)": Chromium then restyles the whole subtree of each ":has\(\)" anchor after each insert/,
      ),
      expect.stringContaining(NESTED_ANCHOR),
      expect.stringContaining(OPEN_ARGUMENT),
    ]);
  });

  it.each([
    ["root-anchor.css", ROOT_ANCHOR],
    ["open-subject.css", OPEN_SUBJECT],
    ["nested-anchor.css", NESTED_ANCHOR],
    ["open-argument.css", OPEN_ARGUMENT],
    ["unreadable.css", UNREADABLE],
  ])("fails each rule of %s", async (name, message) => {
    for (const rule of await rules(name))
      expect(checkSelectors("styles.css", rule), rule).toContainEqual(
        expect.stringContaining(message),
      );
  });

  it("names the class prefix of the plugin that ships the stylesheet", () => {
    expect(
      readSelectors("styles.css", ":root:has(.x) .y{top:0}", "zpr").failures,
    ).toEqual([
      expect.stringContaining('on a class (".zpr-owner:has(…) .target")'),
    ]);
    for (const rule of [
      ".a:has(.b) > div{top:0}",
      ".a:is(.b:has(.c) .d){top:0}",
    ])
      expect(readSelectors("styles.css", rule, "zpr").failures).toEqual([
        expect.stringContaining(
          "in Tailwind zpr:[:where(.zpr-owner):has(…)_&]:…",
        ),
      ]);
  });

  it("quotes the warning and its place for a rule that lightningcss cannot read", () => {
    expect(
      checkSelectors("styles.css", ".ok{color:red}\nhtml:has(.x .y{opacity:1}"),
    ).toEqual([
      'styles.css holds a rule with ":has()" that lightningcss reads with a warning, at line 2, column 26 (lightningcss: Unexpected end of input). The ":has()" check cannot see such a rule whole, and Chromium may still apply it. Write the rule so that lightningcss reads it with no warning (policies/has-selectors.md).',
    ]);
  });

  it("passes each rule of warning-only.css, which lightningcss warns on and which holds no :has(), and notes its warning", async () => {
    for (const rule of await rules("warning-only.css"))
      expect(readSelectors("styles.css", rule), rule).toEqual({
        failures: [],
        notes: [
          expect.stringMatching(
            /^styles\.css: lightningcss gives a warning at line 1, column \d+ \(lightningcss: .+\), on a rule with no ":has\(\)"$/,
          ),
        ],
      });
  });

  it("passes a named target after a top-level anchor, a subject :has(), and an argument of classes, ids and state pseudo-classes", async () => {
    for (const rule of await rules("scoped-has.css"))
      expect(checkSelectors("styles.css", rule), rule).toEqual([]);
  });

  it("joins the stylesheet check to a plugin's report", async () => {
    const dir = await app(
      "costly-sheet",
      {},
      { "main.js": "", "styles.css": ".a:is(.b:has(.c) *){opacity:1}" },
    );
    const report = await checkBundle(
      "costly-sheet",
      {
        profile: bundledPlugin(),
        runtime: OBSIDIAN_MODULE_ONLY,
      },
      dir,
    );
    expect(report.failures).toEqual([
      expect.stringContaining(OPEN_SUBJECT),
      expect.stringContaining(NESTED_ANCHOR),
    ]);
  });
});

describe("checkResetLayer", () => {
  const rule = ".zt-root *,.zt-root :after{border:0 solid;margin:0;padding:0}";
  const reset = `@layer base{${rule}}`;
  const other = "@layer base{.zt-root .native *{all:revert-layer}}";
  const utility = "@layer utilities{.spaced{padding:1px}}";

  it.each([
    [
      "a statement before both",
      `@layer theme,base,utilities;${utility}${reset}`,
    ],
    ["the blocks in order", `${reset}${utility}`],
  ])("passes a sheet with %s", (_, css) => {
    expect(checkResetLayer("styles.css", css)).toEqual([]);
  });

  it.each([
    [
      "no statement and the utilities first",
      `${utility}${reset}`,
      'in the layer "base", which is not before "utilities" (layers: utilities, base)',
    ],
    [
      "a layer block of a feature before the statement",
      `@supports (color:red){${utility}}@layer base,utilities;${reset}`,
      'in the layer "base", which is not before "utilities" (layers: utilities, base)',
    ],
    [
      "the reset outside the layers and another rule in base",
      `@layer base,utilities;${rule}${other}${utility}`,
      "outside the cascade layers",
    ],
    [
      "the reset among the utilities and another rule in base",
      `@layer base,utilities;${other}@layer utilities{${rule}.spaced{padding:1px}}`,
      'in the layer "utilities", which is not before "utilities"',
    ],
    [
      "a second reset outside the layers",
      `${reset}${utility}${rule}`,
      "outside the cascade layers",
    ],
    [
      "no reset and another rule in base",
      `${other}${utility}`,
      'holds the zt: utilities and no reset ".zt-root *"',
    ],
  ])("fails a sheet with %s", (_, css, where) => {
    expect(checkResetLayer("styles.css", css)).toEqual([
      expect.stringContaining(where),
    ]);
  });

  it("joins the reset check to a plugin's report", async () => {
    const dir = await app(
      "late-reset",
      {},
      { "main.js": "", "styles.css": `${utility}${reset}` },
    );
    const report = await checkBundle(
      "late-reset",
      {
        profile: bundledPlugin(),
        runtime: OBSIDIAN_MODULE_ONLY,
        utilityPrefix: PUBLISHED_PLUGINS.desktop.utilityPrefix,
      },
      dir,
    );
    expect(report.failures).toEqual([
      expect.stringContaining("(layers: utilities, base)"),
    ]);
  });
});

describe("checkStyleSources", () => {
  const workspace = join(import.meta.dirname, "../../..");

  async function sheet(name: string, css: string) {
    const dir = join(scratch, name);
    await mkdir(join(dir, "src/__fixtures__"), { recursive: true });
    await writeFile(join(dir, "src/entry.css"), css);
    await writeFile(join(dir, "src/view.tsx"), '<i class="zt:p-1" />');
    await writeFile(join(dir, "src/view.test.ts"), '"zt:p-2"');
    await writeFile(join(dir, "src/__fixtures__/case.ts"), '"zt:p-3"');
    await writeFile(join(dir, "src/notes.md"), "zt:p-4");
    return join(name, "src/entry.css");
  }

  it("fails a stylesheet whose sources reach test, fixture and Markdown files", async () => {
    const entry = await sheet(
      "scans-tests",
      '@import "tailwindcss/utilities.css";',
    );
    expect(
      await checkStyleSources(scratch, {
        stylesheet: entry,
        base: "scans-tests",
        prefix: "tw",
      }),
    ).toEqual([
      expect.stringContaining("scans 3 test, fixture or Markdown files"),
    ]);
  });

  it("passes a stylesheet that leaves those files out", async () => {
    const entry = await sheet(
      "skips-tests",
      [
        '@import "tailwindcss/utilities.css" source(none);',
        '@source ".";',
        '@source not "./**/*.test.ts";',
        '@source not "./**/__fixtures__";',
        '@source not "./**/*.md";',
      ].join("\n"),
    );
    expect(
      await checkStyleSources(scratch, {
        stylesheet: entry,
        base: "skips-tests",
        prefix: "tw",
      }),
    ).toEqual([]);
  });

  it("fails each utility that the important modifier makes important", async () => {
    const entry = await sheet(
      "important",
      [
        '@import "tailwindcss/theme.css" prefix(tw);',
        '@import "tailwindcss/utilities.css" source(none) prefix(tw);',
        '@source "./view.tsx";',
      ].join("\n"),
    );
    await writeFile(
      join(scratch, "important/src/view.tsx"),
      "<i class=\"tw:p-1 tw:p-2! tw:!p-3 tw:hover:m-1! tw:content-['!']\" />",
    );
    const failures = await checkStyleSources(scratch, {
      stylesheet: entry,
      base: "important",
      prefix: "tw",
    });
    expect(failures.map((failure) => failure.split('"')[1])).toEqual([
      "tw:!p-3",
      "tw:hover:m-1!",
      "tw:p-2!",
    ]);
    expect(failures[0]).toContain("with !important");
    expect(failures[0]).toContain("with a tw- class");
  });

  it.each(STYLESHEET_ENTRIES)(
    "keeps test class names and important utilities out of $stylesheet",
    async (entry) => {
      expect(await checkStyleSources(workspace, entry)).toEqual([]);
    },
  );
});

describe("checkUtilityPrefix", () => {
  const check = (mainJs: string, styles: string) =>
    checkUtilityPrefix({ mainJs, styles }, "own", ["own", "other"]);

  it("passes a plugin with its own utilities alone", () => {
    expect(check('cx("own:flex")', ".own\\:flex{display:flex}")).toEqual([]);
  });

  it("reads the class names in strings, not a minified name before a colon", () => {
    expect(
      check("switch(e){case other:return 1}var a=b?new other:c", ""),
    ).toEqual([]);
    expect(check("cx(`own:p-1 ${a} other:flex`)", "")).toHaveLength(1);
  });

  it("fails the style sheet and the code that hold a utility of another plugin", () => {
    expect(check("", ".other\\:flex{display:flex}")).toEqual([
      expect.stringContaining('styles.css ships "other:" utilities'),
    ]);
    expect(check('cx("own:p-1 other:flex")', "")).toEqual([
      expect.stringContaining('main.js names a "other:" class'),
    ]);
  });
});

describe("checkRequires", () => {
  const code = 'require("obsidian"); require("node:fs");';

  it("lets the Mobile renderer require obsidian and fails a Node built-in", () => {
    expect(checkRequires("main.js", code, RUNTIMES.mobileRenderer)).toEqual({
      required: ["node:fs", "obsidian"],
      failures: [
        'main.js requires "node:fs", which the Obsidian Mobile renderer does not give',
      ],
    });
  });

  it("lets the desktop Worker require a Node built-in and fails obsidian", () => {
    expect(
      checkRequires("worker.js", code, RUNTIMES.desktopWorker).failures,
    ).toEqual([
      'worker.js requires "obsidian", which the desktop Worker does not give',
    ]);
  });
});

describe("checkRequires on a system command", () => {
  it.each([
    ["main.js", RUNTIMES.desktopRenderer],
    ["worker.js", RUNTIMES.desktopWorker],
  ])("fails %s that can run one", (file, runtime) => {
    expect(
      checkRequires(file, 'require("node:child_process")', runtime).failures,
    ).toEqual([
      `${file} requires "node:child_process", and ZotLit runs no system command`,
    ]);
  });
});

describe("checkRequires reads the calls of the code", () => {
  it("skips a require call in a string, and reads one with a comment before its arguments", () => {
    expect(
      checkRequires(
        "main.js",
        'const worker = \'require("node:fs")\'; require /* view */ ("@codemirror/view"); require(`obsidian`);',
        RUNTIMES.mobileRenderer,
      ),
    ).toEqual({ required: ["@codemirror/view", "obsidian"], failures: [] });
  });
});

describe("checkRequires on a Web Worker", () => {
  it("fails every required module, a platform module and a Node built-in", () => {
    expect(
      checkRequires(
        "worker.js",
        'require("obsidian"); require("node:fs"); require("fs");',
        RUNTIMES.webWorker,
      ).failures,
    ).toEqual([
      'worker.js requires "fs", which a Web Worker does not give',
      'worker.js requires "node:fs", which a Web Worker does not give',
      'worker.js requires "obsidian", which a Web Worker does not give',
    ]);
  });
});

describe("checkBundleRuntime", () => {
  it("rejects a benchmark command in the Mobile host", () => {
    const { failures } = checkBundleRuntime(
      "mobile",
      {
        file: "main.js",
        code: 'const id = "run-replica-benchmark";',
        developmentOnly: ["run-replica-benchmark"],
      },
      RUNTIMES.mobileRenderer,
    );
    expect(failures).toEqual([
      'main.js holds "run-replica-benchmark", which only a development build may hold',
    ]);
  });

  it("reports the required modules of a built root", async () => {
    const dir = await app(
      "mobile",
      {},
      { "main.js": 'require("obsidian"); require("@codemirror/view");' },
    );
    const report = checkBundleRuntime(
      "mobile",
      await bundleFile(join(dir, "dist", "main.js")),
      RUNTIMES.mobileRenderer,
    );
    expect(report).toEqual({
      name: "mobile",
      lines: ["requires @codemirror/view, obsidian"],
      failures: [],
    });
  });

  it("fails a built root that requires a module its runtime does not give", async () => {
    const dir = await app(
      "mobile-node",
      {},
      { "main.js": 'require("node:path");' },
    );
    const report = checkBundleRuntime(
      "mobile",
      await bundleFile(join(dir, "dist", "main.js")),
      RUNTIMES.mobileRenderer,
    );
    expect(report.failures).toEqual([
      'main.js requires "node:path", which the Obsidian Mobile renderer does not give',
    ]);
  });
});

describe("checkModuleLevelRequires", () => {
  const mobile = RUNTIMES.mobileRenderer;

  it("lets the module level require what the Mobile renderer gives", () => {
    expect(
      checkModuleLevelRequires(
        "main.js",
        'let a = require("obsidian"), b = require("@codemirror/view");',
        mobile,
      ),
    ).toEqual([]);
  });

  it("holds a require inside a function to the plugin's own runtime", () => {
    const code = [
      'const lazy = { get m() { return require("node:fs"); } };',
      'const load = () => require("node:path");',
      'function open() { return globalThis.require("node:os"); }',
      'class Store { read() { return require("node:zlib"); } }',
    ].join("\n");
    expect(checkModuleLevelRequires("main.js", code, mobile)).toEqual([]);
    expect(
      checkRequires("main.js", code, RUNTIMES.desktopRenderer).failures,
    ).toEqual([]);
  });

  it("fails a Node built-in required where the file is evaluated", () => {
    const code = [
      'let a = require("obsidian");',
      'const fs = require("node:fs");',
      'const os = globalThis.require("node:os");',
      "{ const path = require(`node:path`); }",
      'if (true) require("node:fs");',
    ].join("\n");
    expect(checkModuleLevelRequires("main.js", code, mobile)).toEqual([
      'main.js requires "node:fs" at its module level, which the Obsidian Mobile renderer does not give',
      'main.js requires "node:os" at its module level, which the Obsidian Mobile renderer does not give',
      'main.js requires "node:path" at its module level, which the Obsidian Mobile renderer does not give',
    ]);
  });

  it("fails a computed name at the module level", () => {
    expect(
      checkModuleLevelRequires("main.js", "const m = require(name);", mobile),
    ).toEqual([
      "main.js requires a computed name at its module level, which the Obsidian Mobile renderer cannot hold",
    ]);
  });

  it("leaves a require that the file declares itself", () => {
    expect(
      checkModuleLevelRequires(
        "main.js",
        'const require = makeRequire(); require("node:fs");',
        mobile,
      ),
    ).toEqual([]);
  });

  it("holds the shipped desktop plugin to the Mobile renderer at its module level", async () => {
    const dir = await app(
      "module-level",
      {},
      {
        "main.js":
          'let a = require("obsidian"); if (globalThis.never) require("node:fs");',
        "styles.css": "",
      },
    );
    const plugin = {
      profile: bundledPlugin(),
      runtime: RUNTIMES.desktopRenderer,
    };
    expect((await checkBundle("desktop", plugin, dir)).failures).toEqual([]);
    expect(
      (
        await checkBundle(
          "desktop",
          { ...plugin, moduleLevelRuntime: RUNTIMES.mobileRenderer },
          dir,
        )
      ).failures,
    ).toEqual([
      'main.js requires "node:fs" at its module level, which the Obsidian Mobile renderer does not give',
    ]);
  });
});

describe("checkLoadedBuiltins", () => {
  const getter = (name: string, id: string) =>
    `let ${name}$m; const ${name} = { get m() { return ${name}$m ??= require("${id}"); } };`;
  const lazy = [
    'require("obsidian");',
    getter("url", "node:url"),
    getter("fs", "node:fs"),
    "module.exports = class { run() { return [url.m, fs.m]; } };",
  ].join("\n");

  it("counts the Node built-ins of a bundle and passes the ones it loads at their first use", async () => {
    await expect(checkLoadedBuiltins("main.js", lazy)).resolves.toEqual({
      line: "main.js loads 0 of its 2 Node built-ins while it loads",
      failures: [],
    });
  });

  it("fails a built-in that the bundle loads while it loads, through a getter or a require", async () => {
    const code = `${lazy}\nurl.m = Object(url.m);\nrequire("node:os");`;
    const { line, failures } = await checkLoadedBuiltins("main.js", code);
    expect(line).toBe("main.js loads 2 of its 3 Node built-ins while it loads");
    expect(failures).toEqual([
      expect.stringMatching(/^main\.js loads "node:os" while it loads: /),
      expect.stringMatching(/^main\.js loads "node:url" while it loads: /),
    ]);
  });
});

describe("checkFloorLoad", () => {
  const entry = `module.exports = class extends require("obsidian").Plugin {
    static floor = { fills: ["Temporal", "Symbol.dispose", "Set.prototype.union", "Iterator", "Iterator.prototype.map"] };
    async onload() { Temporal.Now.instant(); }
  };`;

  it("passes an entry that reads the floor APIs after it loads", async () => {
    await expect(checkFloorLoad("main.js", entry)).resolves.toEqual([]);
  });

  it("passes an entry that only tests for a floor API while it loads", async () => {
    const code = 'if (typeof Temporal === "object") Temporal.Now.instant();';
    await expect(checkFloorLoad("main.js", code + entry)).resolves.toEqual([]);
  });

  it.each([
    ["Temporal", "const at = Temporal.Now.instant();"],
    ["Temporal", "const early = Promise.resolve().then(() => Temporal.Now);"],
    [
      "Temporal",
      'if (!require("obsidian").Platform.isDesktopApp) window.Temporal;',
    ],
    ["Symbol.dispose", "class Store { [Symbol.dispose]() {} }"],
    ["Iterator.prototype.map", "[].values().map(String);"],
  ])("fails an entry that reads %s while it loads: %s", async (api, code) => {
    await expect(checkFloorLoad("main.js", code + entry)).resolves.toEqual([
      expect.stringContaining(
        `main.js reads ${api} while it loads, before the floor fill: import the module that does it inside \`load\` of shellEntry`,
      ),
    ]);
  });

  it("fails an entry that runs code of the body while it loads", async () => {
    await expect(
      checkFloorLoad("main.js", `document.createElement("div");${entry}`),
    ).resolves.toEqual([
      expect.stringContaining(
        "main.js runs more than its entry while it loads",
      ),
    ]);
  });

  it("fails a plugin with a Mobile floor whose class shellEntry did not make", async () => {
    const dir = await app(
      "no-floor",
      { obsidian: { mobileFloor: { androidWebView: 149, ios: "26.2" } } },
      {
        "main.js":
          'module.exports = class extends require("obsidian").Plugin {};',
        "styles.css": "",
      },
    );
    const report = await checkBundle(
      "no-floor",
      {
        profile: bundledPlugin(),
        runtime: OBSIDIAN_MODULE_ONLY,
      },
      dir,
    );
    expect(report.failures).toContainEqual(
      expect.stringContaining("exports a plugin class with no floor"),
    );
  });
});

describe("checkFreeGlobals", () => {
  const mobile = RUNTIMES.mobileRenderer;

  it("lets the Mobile renderer bundle read only what it declares or tests", () => {
    const code = [
      'if (typeof process === "undefined") run();',
      "function wrap(Buffer) { return Buffer.from(1); }",
      "const process = { env: {} }; use(process.env);",
      "const box = { process: 1, Buffer: 2 }; use(box.process, box.Buffer);",
      'const env = typeof process === "object" && process.env && process.env.DEBUG;',
      'const own = typeof Buffer !== "undefined" ? Buffer.alloc(1) : null;',
      'if (typeof Buffer === "function") { use(Buffer.from(1)); }',
    ].join("\n");
    expect(checkFreeGlobals("main.js", code, mobile)).toEqual([]);
  });

  it("fails a free process or Buffer from a bundled dependency", () => {
    const code =
      'function dep() { return process.env.NODE_ENV + Buffer.from(1); } typeof process; typeof Buffer === "x" || 1; use(Buffer);';
    expect(checkFreeGlobals("main.js", code, mobile)).toEqual([
      expect.stringMatching(
        /^main\.js reads the free global "Buffer", which the Obsidian Mobile renderer does not give, in ".*Buffer\.from\(1\)/,
      ),
      expect.stringMatching(
        /^main\.js reads the free global "process", which the Obsidian Mobile renderer does not give, in ".*process\.env/,
      ),
    ]);
  });

  it.each([
    ["Error.isError", "Error.isError(value);"],
    ["Error.isError", 'Error["isError"](value);'],
    ["Error.isError", "globalThis.Error.isError(value);"],
    ["Symbol.dispose", "store?.[Symbol.dispose]();"],
  ])("fails a Web Worker root that reads %s: %s", (api, code) => {
    expect(checkFreeGlobals("worker.js", code, RUNTIMES.webWorker)).toEqual([
      expect.stringContaining(`worker.js reads the free global "${api}"`),
    ]);
  });

  it("lets a Web Worker root test a floor API before it reads it", () => {
    const code = [
      'if (typeof Error.isError === "function") Error.isError(value);',
      "globalThis.Temporal?.Now.instant();",
      "const temporal = globalThis.Temporal; use(temporal !== undefined);",
      "function wrap(Error) { return Error.isError(value); }",
      "use(own.Temporal, own.Error.isError);",
    ].join("\n");
    expect(checkFreeGlobals("worker.js", code, RUNTIMES.webWorker)).toEqual([]);
  });

  it("leaves a runtime that lists no missing global", () => {
    expect(
      checkFreeGlobals(
        "main.js",
        "process.exit(Buffer.alloc(1));",
        RUNTIMES.desktopRenderer,
      ),
    ).toEqual([]);
  });

  it("fails a built root that reads a free global its runtime does not give", async () => {
    const dir = await app(
      "mobile-process",
      {},
      { "main.js": "run(process.env);" },
    );
    const report = checkBundleRuntime(
      "mobile",
      await bundleFile(join(dir, "dist", "main.js")),
      RUNTIMES.mobileRenderer,
    );
    expect(report.failures).toEqual([
      expect.stringContaining('reads the free global "process"'),
    ]);
  });
});
