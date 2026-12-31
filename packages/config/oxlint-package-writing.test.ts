import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, matchesGlob } from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import type { Rule } from "./oxlint-ast.ts";
import { findWorkspaceRoot } from "./oxlint-ast.ts";
import { loadOxlintConfig, oxlintConfigFiles } from "./oxlint-configs.ts";
import {
  companionSettings,
  headlessSettings,
  pluginWriting,
  readerSettings,
  writingOf,
} from "./oxlint-package-writing.ts";
import { pluginCodeSettings } from "./oxlint-plugin-code.ts";
import { isLintPlugin } from "./oxlint-rule-docs.ts";
import { resolvedRules } from "./resolved-rules.ts";
import type { ImportPattern, RestrictedImports } from "./restrict-imports.ts";
import { regex } from "./src/worker/regex.ts";

const packageSubpath = "@zotlit/[\\w-]+/[\\w./-]*\\w";
const moduleName = "(?:@zotlit/[\\w-]+|obsidian)";
const moduleAfterFrom = `(?<=\\b(?:from|of) )${moduleName}\\b(?![/-]|\\.\\w)`;
const quotedModule = `(?<=["'\`])${moduleName}(?=["'\`])`;
const namedImport = regex(
  `${packageSubpath}|${moduleAfterFrom}|${quotedModule}`,
  "g",
);
const namedPrefix = regex("\\bz(?:t|pr):", "g");
const namedClass = regex("\\bz(?:t|pr)-", "g");

const pluginFiles = readdirSync(import.meta.dirname).filter(
  (name) =>
    name.startsWith("oxlint-plugin-") &&
    name.endsWith(".ts") &&
    !name.endsWith(".test.ts"),
);
type RuleWithMessages = Rule & {
  readonly meta?: { readonly messages?: Readonly<Record<string, string>> };
};
const rules = new Map(
  (
    await Promise.all(
      pluginFiles.map(
        (name) =>
          import(/* @vite-ignore */ `./${name}`) as Promise<{
            default?: unknown;
          }>,
      ),
    )
  )
    .map((module) => module.default)
    .filter(isLintPlugin)
    .flatMap(({ meta, rules: own }) =>
      Object.entries(own).map(([name, rule]): [string, RuleWithMessages] => [
        `${meta.name}/${name}`,
        rule as RuleWithMessages,
      ]),
    ),
);
const messagesOf = (rule: RuleWithMessages | undefined): string[] =>
  Object.values(rule?.meta?.messages ?? {});

const optionMessages = (options: unknown): string[] =>
  typeof options !== "object" || options === null
    ? []
    : Object.entries(options).flatMap(([key, value]: [string, unknown]) =>
        key === "message" && typeof value === "string"
          ? [value]
          : optionMessages(value),
      );

const inGroup = ({ group = [] }: ImportPattern, specifier: string): boolean =>
  group.reduce(
    (inside, glob) =>
      glob.startsWith("!")
        ? inside && !matchesGlob(specifier, glob.slice(1))
        : inside || matchesGlob(specifier, glob),
    false,
  );

const wholeModule = (restriction: {
  importNames?: string[];
  allowImportNames?: string[];
}) => !restriction.importNames && !restriction.allowImportNames;

const refuses = (
  { patterns, paths }: RestrictedImports,
  specifier: string,
): boolean =>
  patterns.some((each) => wholeModule(each) && inGroup(each, specifier)) ||
  paths.some((each) => wholeModule(each) && each.name === specifier);

interface Limits {
  readonly packageName: string;
  readonly imports: RestrictedImports;
  readonly ownUtilities: string;
  readonly stylesheetUtilities: string;
}

function refusedNames(message: string, limits: Limits): string[] {
  const { packageName, imports, ownUtilities, stylesheetUtilities } = limits;
  const modules = [...message.matchAll(namedImport)]
    .map(([name]) => name)
    .filter(
      (name) =>
        name !== packageName &&
        !name.startsWith(`${packageName}/`) &&
        refuses(imports, name),
    );
  const prefixes = [...message.matchAll(namedPrefix)]
    .map(([name]) => name)
    .filter((name) => !ownUtilities.includes(name));
  const classes = [...message.matchAll(namedClass)]
    .map(([name]) => name)
    .filter((name) => !stylesheetUtilities.includes(name.replace("-", ":")));
  return [...modules, ...prefixes, ...classes];
}

const root = findWorkspaceRoot();
const sources = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate"],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\n")
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file));

const own = new Map(
  (
    await Promise.all(
      oxlintConfigFiles.map(
        async (file) => [dirname(file), await loadOxlintConfig(file)] as const,
      ),
    )
  ).filter(
    ([directory, config]) =>
      directory !== "." && writingOf(config) !== pluginWriting,
  ),
);
const filesOf = (directory: string): string[] =>
  sources.filter(
    (file) =>
      file.startsWith(`${directory}/`) && !oxlintConfigFiles.includes(file),
  );
const resolved = resolvedRules(own, [...own.keys()].flatMap(filesOf));

const placeholder = regex("\\{\\{(\\w+)}}", "g");
const filled = (message: string, writing: object): string =>
  message.replaceAll(placeholder, (all, field: string) =>
    field in writing ? String(Reflect.get(writing, field)) : all,
  );
const { languageEdit: _, ...required } = pluginWriting;
const requiredFields = new Set(Object.keys(required));
const unfilled = (message: string): string[] =>
  [...message.matchAll(placeholder)]
    .map(([, field = ""]) => field)
    .filter((field) => requiredFields.has(field));

const writingsWithEachMessageChecked: ReadonlySet<object> = new Set(
  [companionSettings, headlessSettings, readerSettings].map(
    ({ zotlit }) => zotlit,
  ),
);

describe("each message names what the package of the file may write", () => {
  it("reads the packages that do not take the record of plugin code", () => {
    assert.deepEqual(
      [
        "apps/zotero",
        "packages/pdf-reader",
        "packages/shared",
        "packages/ui",
      ].filter((directory) => !own.has(directory)),
      [],
    );
  });

  for (const [directory, config] of own)
    for (const [writing, files] of Map.groupBy(filesOf(directory), (filename) =>
      writingOf({ ...config, filename }),
    ))
      it(`${files[0]} and the files with its record`, () => {
        const found = new Map<string, string>();
        const checked = new Set<string>();
        for (const file of files) {
          const entries = resolved.get(file)!;
          const [imports] = entries.get("no-restricted-imports") as [
            RestrictedImports,
          ];
          const zone = JSON.stringify(imports);
          const check = (
            source: string,
            text: string,
            { checkNames }: { checkNames: boolean },
          ) => {
            if (checked.has(zone + text)) return;
            checked.add(zone + text);
            const message = filled(text, writing);
            for (const name of [
              ...unfilled(message),
              ...(checkNames
                ? refusedNames(message, {
                    packageName: `@zotlit/${basename(directory)}`,
                    imports,
                    ownUtilities: writing.utilities,
                    stylesheetUtilities: writingOf(config).utilities,
                  })
                : []),
            ])
              found.set(
                `${source} names ${name}: ${message}`,
                `${source} in ${file} names ${name}: ${message}`,
              );
          };
          for (const [field, text] of Object.entries(writing))
            check(`the record (${field})`, text, { checkNames: true });
          for (const [rule, options] of entries)
            for (const message of [
              ...messagesOf(rules.get(rule)),
              ...optionMessages(options),
            ])
              check(rule, message, {
                checkNames: writingsWithEachMessageChecked.has(
                  writingOf(config),
                ),
              });
        }
        assert.ok(checked.size > 0);
        assert.deepEqual(
          [...found.values()],
          [],
          "Build this advice from the record of the package (packages/config/oxlint-package-writing.ts), or turn the rule off where its case cannot come up.",
        );
      });
});

it("no rule passes such advice to its message as data, where the test above cannot read it", () => {
  const known = [...rules.values()].flatMap((rule) => [
    ...messagesOf(rule),
    rule.meta?.docs?.description ?? "",
  ]);
  const hidden: string[] = [];
  for (const name of pluginFiles.filter(
    (file) => file !== "oxlint-plugin-code.ts",
  )) {
    const file = join(import.meta.dirname, name);
    const check = (text: string) => {
      if (
        /\s/.test(text) &&
        [namedImport, namedPrefix, namedClass].some(
          (name) => text.search(name) >= 0,
        ) &&
        !known.some((message) => message.includes(text))
      )
        hidden.push(`${name}: ${text}`);
    };
    new Visitor({
      Literal({ value }) {
        if (typeof value === "string") check(value);
      },
      TemplateElement({ value }) {
        check(value.cooked ?? value.raw);
      },
    }).visit(parseSync(file, readFileSync(file, "utf8")).program);
  }
  assert.deepEqual(
    hidden,
    [],
    "Write the advice in meta.messages, or in the record of each package (packages/config/oxlint-package-writing.ts).",
  );
});

const obsidianApi = [
  "@zotlit/obsidian-",
  "@zotlit/plugin-",
  "obsidian-kit",
  "from obsidian",
  "is-phone",
  "useIsPhone",
  "Platform.",
  "App#",
  "Vault#",
  "setTooltip",
  "setCssProps",
];
for (const file of [
  "packages/shared/src/async/delay.ts",
  "packages/shared/src/cannot-fail.test.ts",
  "apps/zotero/src/main.ts",
  "apps/zotero/src/kit/log.test.ts",
])
  it(`the advice for ${file} names no API of Obsidian`, () => {
    const directory = file.split("/", 2).join("/");
    const writing = writingOf({ ...own.get(directory), filename: file });
    const advice = [...resolved.get(file)!.keys()]
      .flatMap((rule) => messagesOf(rules.get(rule)))
      .filter((message) => unfilled(message).length > 0)
      .map((message) => filled(message, writing));
    assert.ok(advice.length > 0);
    assert.deepEqual(
      [...advice, ...Object.values(writing)].filter((text) =>
        obsidianApi.some((name) => text.includes(name)),
      ),
      [],
    );
  });

RuleTester.describe = (name, fn) => {
  describe(name, fn);
};
RuleTester.it = (name, fn) => {
  it(name, fn);
};
const reader = readerSettings;
const headless = headlessSettings;
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

for (const { rule, code, options, messages } of [
  {
    rule: "zotlit-obsidian/no-html-popover",
    code: "<div popover />",
    messages: [
      [reader, /ReaderHost\.menu, a pop-over with ReaderHost\.popover/],
      [headless, /through the props of the part/],
    ],
  },
  {
    rule: "zotlit-services/atom-registry-make",
    code: 'import * as AtomRegistry from "effect/reactivity/AtomRegistry";\nAtomRegistry.make();',
    messages: [
      [reader, /^Use the one registry of the reader/],
      [headless, /from the props of the part/],
    ],
  },
  {
    rule: "zotlit-runtime/no-app-kind-branch",
    code: "facts.isPhone;",
    messages: [
      [reader, /add a member to ReaderHost.+read ReaderHost\.platform/],
      [headless, /from the props of the part/],
    ],
  },
  {
    rule: "obsidianmd/platform",
    code: "navigator.platform;",
    messages: [[reader, /Read ReaderHost\.platform/]],
  },
  {
    rule: "obsidianmd/no-static-styles-assignment",
    code: 'el.style.color = "red";',
    messages: [[reader, /`element\.style\.color`.+with `style\.setProperty`/]],
  },
  {
    rule: "obsidianmd/no-restricted-globals",
    code: "app.vault;",
    messages: [[reader, /Reach the host through ReaderHost/]],
  },
  {
    rule: "zotlit-search/no-lowercase-match",
    code: "title.toLowerCase().includes(query.toLowerCase());",
    messages: [
      [reader, /with FindSession/],
      [headless, /from the props of the part/],
    ],
  },
  {
    rule: "obsidianmd/no-restricted-globals",
    code: "localStorage.getItem(key);",
    messages: [[reader, /'localStorage'\. Use ReaderHost\.storage/]],
  },
  {
    rule: "zotlit-effect-tests/no-notice-mock",
    code: 'vi.mock("@zotlit/obsidian-kit/notice.ts");',
    messages: [[reader, /which testHost \(test\/host\.ts\) records/]],
  },
  {
    rule: "obsidianmd/hardcoded-config-path",
    code: 'const folder = ".obsidian/plugins";',
    messages: [[reader, /`\.obsidian`.+add a member to ReaderHost/]],
  },
  {
    rule: "obsidianmd/prefer-get-language",
    code: 'localStorage.getItem("language");',
    messages: [[reader, /^Take a text from ReaderHost\.t/]],
  },
  {
    rule: "obsidianmd/prefer-get-language",
    code: 'import detector from "i18next-browser-languagedetector";',
    messages: [[reader, /^Take a text from ReaderHost\.t/]],
  },
  {
    rule: "obsidianmd/prefer-abstract-input-suggest",
    code: 'createPopper(input, list, { modifiers: [{ name: "sameWidth" }] });',
    messages: [[reader, /Show the list with ReaderHost\.popover/]],
  },
  {
    rule: "zotlit-errors/no-effect-die",
    code: 'import { Effect } from "effect";\nEffect.die(error);',
    messages: [
      [reader, /reportFailure\(effect, report\)/],
      [headless, /a catch that gives the failure to the plugin/],
    ],
  },
  {
    rule: "zotlit-errors/no-effect-or-die",
    code: 'import { Effect } from "effect";\nEffect.orDie(load);',
    messages: [
      [reader, /reportFailure\(effect, report\)/],
      [headless, /a catch that gives the failure to the plugin/],
    ],
  },
  {
    rule: "zotlit-errors/no-throw-in-effect",
    code: 'import { Effect } from "effect";\nEffect.gen(function* () { throw error; });',
    messages: [
      [reader, /reportFailure\(effect, report\)/],
      [headless, /a catch that gives the failure to the plugin/],
    ],
  },
  {
    rule: "zotlit-obsidian/no-obsidian-sleep",
    code: "sleep(10);",
    messages: [
      [reader, /Wait with Effect\.sleep/],
      [headless, /windowOf in src\/window-of\.ts/],
    ],
  },
  {
    rule: "obsidianmd/no-restricted-globals",
    code: "fetch(url);",
    messages: [[reader, /'fetch'\. Take the bytes from the `read`/]],
  },
  {
    rule: "zotlit-effect-tests/service-stub",
    code: 'const fake = {} as Vault["Service"];',
    messages: [
      [reader, /^Build the fake with Tag\.of/],
      [headless, /its props as typed values/],
    ],
  },
  {
    rule: "zotlit-effect-tests/no-local-logger",
    code: 'import { Logger } from "effect";\nLogger.layer([]);',
    messages: [[reader, /recordWaiter \(test\/records\.ts\)/]],
  },
  {
    rule: "zotlit-tests/no-markup-assertion",
    code: 'expect(el.className).toBe("a");',
    messages: [
      [reader, /data-zpr-part/],
      [headless, /src\/states\.ts/],
    ],
  },
  {
    rule: "zotlit-effect-tests/typed-fake",
    code: "take({ path } as never);",
    options: [{ stubService: true }],
    messages: [[reader, /testHost \(test\/host\.ts\)/]],
  },
  {
    rule: "zotlit-errors/no-exists-check-before-file-op",
    code: 'import { existsSync, readFileSync } from "node:fs";\nif (existsSync(path)) readFileSync(path);',
    messages: [
      [reader, /test its `code` \("ENOENT"\)/],
      [headless, /test its `code` \("ENOENT"\)/],
    ],
  },
  {
    rule: "zotlit-tests/no-mutation-observer",
    code: "new MutationObserver(changed);",
    messages: [
      [reader, /\(an atom of makeReaderAtoms .+ recordWaiter/],
      [headless, /\(a callback in the props of the part\)/],
      [{}, /\(a model, a store or a service\)/],
    ],
  },
  {
    rule: "zotlit-regex/capture-group",
    code: "/(a)/.exec(text);",
    messages: [[headless, /read the text in the plugin/]],
  },
  {
    rule: "zotlit-regex/arkregex-import",
    code: 'import { regex } from "arkregex";',
    messages: [[headless, /^Read the text in the plugin/]],
  },
  {
    rule: "zotlit-regex/dynamic-pattern",
    code: "new RegExp(source);",
    messages: [[headless, /Take a function that matches/]],
  },
] satisfies readonly {
  rule: string;
  code: string;
  options?: { stubService: boolean }[];
  messages: readonly (readonly [object, RegExp])[];
}[])
  tester.run(rule, rules.get(rule)!, {
    valid: [],
    invalid: messages.map(([settings, message]) => ({
      code,
      ...(options && { options }),
      settings,
      errors: [{ message }],
    })),
  });

for (const [rule, code, message] of [
  [
    "zotlit-regex/capture-group",
    "/(a)/.exec(text);",
    /build the pattern with regex/,
  ],
  [
    "zotlit-regex/dynamic-pattern",
    "new RegExp(source);",
    /Build the pattern with regex/,
  ],
  [
    "zotlit-regex/arkregex-import",
    'import { regex } from "arkregex";',
    /^Import regex from @zotlit\/config\/regex/,
  ],
] as const)
  tester.run(
    `${rule} in the tests and the lint plugin of @zotlit/ui`,
    rules.get(rule)!,
    {
      valid: [],
      invalid: ["src/tabs.test.tsx", "lint/oxlint-plugin.ts"].map((file) => ({
        code,
        filename: join(root, "packages/ui", file),
        settings: headless,
        errors: [{ message }],
      })),
    },
  );

tester.run(
  "no-effect-die in the build of the reader",
  rules.get("zotlit-errors/no-effect-die")!,
  {
    valid: [],
    invalid: [
      {
        code: 'import { Effect } from "effect";\nEffect.die(error);',
        filename: join(root, "packages/pdf-reader/build/build-css.ts"),
        settings: reader,
        errors: [{ message: /cannotFail\(reason\)/ }],
      },
    ],
  },
);

tester.run(
  "the record of a folder",
  rules.get("zotlit-services/atom-registry-make")!,
  {
    valid: [],
    invalid: [
      {
        code: 'import { make } from "effect/reactivity/AtomRegistry";',
        filename: join(root, "packages/pdf-reader/src/obsidian/view.ts"),
        settings: reader,
        errors: [{ message: /^Make the registry with `makeViewRegistry`/ }],
      },
    ],
  },
);

tester.run(
  "no-app-kind-branch with the settings of a package",
  rules.get("zotlit-runtime/no-app-kind-branch")!,
  {
    valid: [],
    invalid: await Promise.all(
      (
        [
          ["packages/shared", /as a Context\.Service that each host supplies/],
          ["apps/zotero", /a service of src\/kit, such as ZoteroEnv/],
          ["packages/notes", /`\.is-phone` in CSS, useIsPhone\(\)/],
        ] as const
      ).map(async ([directory, message]) => ({
        name: directory,
        code: "facts.isPhone;",
        filename: join(root, directory, "src/probe.ts"),
        settings: {
          zotlit: writingOf(
            await loadOxlintConfig(`${directory}/oxlint.config.ts`),
          ),
        },
        errors: [{ message }],
      })),
    ),
  },
);

const readsLanguage =
  'import { moment } from "obsidian";\nmoment.locale(localStorage.getItem("language"));';
const languageEdit = {
  desc: 'Replace with `getLanguage()` from "obsidian", which returns "en" rather than null when no language is set (needs Obsidian 1.8.7 or later).',
  output:
    'import { moment, getLanguage } from "obsidian";\nmoment.locale(getLanguage());',
};
tester.run(
  "the suggested edit of prefer-get-language",
  rules.get("obsidianmd/prefer-get-language")!,
  {
    valid: [],
    invalid: [
      {
        name: "a plugin package",
        settings: pluginCodeSettings,
        suggestions: [languageEdit],
      },
      {
        name: "the plugin code of the reader",
        settings: reader,
        filename: join(root, "packages/pdf-reader/src/obsidian/view.ts"),
        suggestions: [languageEdit],
      },
      {
        name: "the reader core, which refuses the import",
        settings: reader,
        filename: join(root, "packages/pdf-reader/src/core/view.ts"),
      },
    ].map(({ suggestions, ...each }) => ({
      ...each,
      code: readsLanguage,
      errors: [{ messageId: "localStorageLanguage", suggestions }],
    })),
  },
);
