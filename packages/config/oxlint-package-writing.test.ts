import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, matchesGlob } from "node:path";
import { describe, it } from "node:test";
import { parseSync, Visitor } from "oxc-parser";
import type { OxlintConfig } from "oxlint";
import { RuleTester } from "oxlint/plugins-dev";

import type { Rule } from "./oxlint-ast.ts";
import { findWorkspaceRoot } from "./oxlint-ast.ts";
import { loadOxlintConfig, oxlintConfigFiles } from "./oxlint-configs.ts";
import type { PackageWriting } from "./oxlint-package-writing.ts";
import {
  headlessWriting,
  readerSettings,
  writingOf,
} from "./oxlint-package-writing.ts";
import { isLintPlugin } from "./oxlint-rule-docs.ts";
import type { ImportPattern, RestrictedImports } from "./restrict-imports.ts";
import { layersOf } from "./restrict-imports.ts";
import { regex } from "./src/worker/regex.ts";

type RuleMap = Record<string, unknown>;

/** The rules whose messages still name an import that the reader core or @zotlit/ui refuses. */
const OPEN_RULES = new Set([
  "obsidianmd/no-restricted-globals",
  "zotlit-effect-tests/no-local-logger",
  "zotlit-effect-tests/service-stub",
  "zotlit-effect-tests/typed-fake",
  "zotlit-errors/no-effect-die",
  "zotlit-errors/no-effect-or-die",
  "zotlit-errors/no-exists-check-before-file-op",
  "zotlit-errors/no-throw-in-effect",
  "zotlit-obsidian/no-obsidian-sleep",
  "zotlit-owners/file-menu",
  "zotlit-owners/library-log-sink",
  "zotlit-owners/zotero-profile",
  "zotlit-regex/arkregex-import",
  "zotlit-regex/as-source",
  "zotlit-regex/capture-group",
  "zotlit-regex/dynamic-pattern",
  "zotlit-runtime/no-dynamic-module",
  "zotlit-services/build-runtime-in-tests",
  "zotlit-tests/no-markup-assertion",
]);

const packageSubpath = "@zotlit/[\\w-]+/[\\w./-]*\\w";
const moduleName = "(?:@zotlit/[\\w-]+|obsidian)";
const moduleAfterFrom = `(?<=\\b(?:from|of) )${moduleName}\\b(?![/-]|\\.\\w)`;
const quotedModule = `(?<=["'\`])${moduleName}(?=["'\`])`;
const namedImport = regex(
  `${packageSubpath}|${moduleAfterFrom}|${quotedModule}`,
  "g",
);
const namedPrefix = regex("\\bz(?:t|pr):", "g");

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
        (name) => import(`./${name}`) as Promise<{ default?: unknown }>,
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
}

function refusedNames(message: string, limits: Limits): string[] {
  const { packageName, imports, ownUtilities } = limits;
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
  return [...modules, ...prefixes];
}

const root = findWorkspaceRoot();
const sources = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate"],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\n")
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file));

function distinctRuleSets(directory: string, config: OxlintConfig) {
  const steps = layersOf(config).flatMap(({ rules, overrides = [] }) => [
    { files: ["**"], excludeFiles: [] as string[], rules },
    ...overrides,
  ]);
  const shapes = new Map<
    string,
    { file: string; writing: PackageWriting; entries: RuleMap }
  >();
  for (const file of sources) {
    if (!file.startsWith(`${directory}/`)) continue;
    const inPackage = file.slice(directory.length + 1);
    const matches = (globs: readonly string[] = []) =>
      globs
        .map((glob) => (glob.includes("/") ? glob : `**/${glob}`))
        .some(
          (glob) => matchesGlob(inPackage, glob) || matchesGlob(file, glob),
        );
    const applied = steps.map(
      (step) => matches(step.files) && !matches(step.excludeFiles),
    );
    const writing = writingOf({ ...config, filename: file });
    const shape = [writing.utilities, ...applied].join();
    if (shapes.has(shape)) continue;
    const entries: RuleMap = {};
    for (const [index, step] of steps.entries())
      if (applied[index]) Object.assign(entries, step.rules);
    shapes.set(shape, { file, writing, entries });
  }
  return [...shapes.values()];
}

describe("each message names what the package of the file may write", async () => {
  const own = (
    await Promise.all(
      oxlintConfigFiles.map(async (file) => ({
        directory: dirname(file),
        config: await loadOxlintConfig(file),
      })),
    )
  ).filter(({ config }) => writingOf(config) !== writingOf({}));

  it("reads the packages that have a record of their own", () => {
    assert.ok(own.length > 0);
  });

  it("lists no more rules than it did when it was made", () => {
    assert.ok(OPEN_RULES.size <= 19);
  });

  for (const { directory, config } of own)
    for (const [writing, ruleSets] of Map.groupBy(
      distinctRuleSets(directory, config),
      (each) => each.writing,
    ))
      it(`${directory}, with ${writing.utilities}`, () => {
        const found = new Map<string, string>();
        let read = 0;
        for (const { file, entries } of ruleSets) {
          const [, imports] = entries["no-restricted-imports"] as [
            string,
            RestrictedImports,
          ];
          const check = (source: string, message: string) => {
            read++;
            for (const name of refusedNames(message, {
              packageName: `@zotlit/${basename(directory)}`,
              imports,
              ownUtilities: writing.utilities,
            }))
              found.set(
                `${source} names ${name}: ${message}`,
                `${source} in ${file} names ${name}: ${message}`,
              );
          };
          for (const [field, text] of Object.entries(writing))
            check(`the record (${field})`, text);
          for (const [rule, entry] of Object.entries(entries)) {
            const [severity, ...options] = [entry].flat();
            if (severity === "off" || OPEN_RULES.has(rule)) continue;
            for (const message of messagesOf(rules.get(rule)))
              check(rule, message);
            for (const message of optionMessages(options)) check(rule, message);
          }
        }
        assert.ok(read > 0);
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
        (text.search(namedImport) >= 0 || text.search(namedPrefix) >= 0) &&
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

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const reader = readerSettings;
const headless = { zotlit: headlessWriting };
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

for (const { rule, code, messages } of [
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
] satisfies readonly {
  rule: string;
  code: string;
  messages: readonly (readonly [object, RegExp])[];
}[])
  tester.run(rule, rules.get(rule)!, {
    valid: [],
    invalid: messages.map(([settings, message]) => ({
      code,
      settings,
      errors: [{ message }],
    })),
  });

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
      { name: "a plugin package", suggestions: [languageEdit] },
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
