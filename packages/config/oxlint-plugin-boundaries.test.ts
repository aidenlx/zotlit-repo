import { resolve } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import boundaries from "./oxlint-plugin-boundaries.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
tester.run("schema-optional-key", boundaries.rules["schema-optional-key"], {
  valid: [
    'import { Schema } from "effect"; Schema.Struct({ page: Schema.optionalKey(Schema.String) })',
    'import { Schema } from "effect"; Schema.Struct({ page: Schema.optionalKey(Schema.UndefinedOr(Schema.String)) })',
    'import * as v from "valibot"; v.object({ page: v.optional(v.string()) })',
    "const optional = (x: number) => x; optional(1)",
  ],
  invalid: [
    {
      code: 'import { Schema } from "effect"; Schema.Struct({ page: Schema.optional(Schema.String) })',
      errors: [{ messageId: "optionalKey" }],
    },
    {
      code: 'import { Schema as S } from "effect"; S.Struct({ page: S.optional(S.String) })',
      errors: [{ messageId: "optionalKey" }],
    },
    {
      code: 'import * as Schema from "effect/Schema"; Schema.Struct({ page: Schema.optional(Schema.String) })',
      errors: [{ messageId: "optionalKey" }],
    },
    {
      code: 'import { optional, String } from "effect/Schema"; ({ page: optional(String) })',
      errors: [{ messageId: "optionalKey" }],
    },
    {
      code: 'import { Schema } from "effect"; const maybe = Schema.optional; ({ page: maybe(Schema.String) })',
      errors: [{ messageId: "optionalKey" }],
    },
    {
      code: 'import { Schema } from "effect"; const { optional } = Schema; ({ page: optional(Schema.String) })',
      errors: [{ messageId: "optionalKey" }],
    },
    {
      code: 'import { Schema } from "effect"; Schema.Struct({ page: Schema.String.pipe(Schema.optional) })',
      errors: [{ messageId: "optionalKey" }],
    },
  ],
});

const envDeclared = boundaries.rules["env-declared"];
const envOptions = [
  {
    envSecrets: ["TOKEN"],
    envPublic: ["NODE_ENV", "A", "B", "C", "ZOTERO_PLUGIN_X"],
    exceptions: [
      { file: "test.ts", key: "name", reason: "a name from the host" },
    ],
  },
];
const envCase = (code: string, extra: { filename?: string } = {}) => ({
  code,
  filename: extra.filename ?? "test.ts",
  options: envOptions,
});

tester.run("env-declared", envDeclared, {
  valid: [
    envCase("process.env.NODE_ENV"),
    envCase('const NAME = "NODE_ENV"; process.env[NAME]'),
    envCase(
      'const NAMES = ["A", "B"] as const; for (const name of NAMES) process.env[name]',
    ),
    envCase(
      'const NAMES = ["A", "B"] as const; NAMES.map((name) => process.env[name])',
    ),
    envCase(
      'const NAMES = { one: "A", two: "B" } as const; process.env[NAMES.one]',
    ),
    envCase('const NAMES = ["A", "B"] as const; process.env[NAMES[someIndex]]'),
    envCase(
      'function requiredEnv(name: string) { return process.env[name] } requiredEnv("A")',
    ),
    envCase(
      'import { loadEnv } from "vite"; const env = loadEnv("dev", ".", "ZOTERO_PLUGIN_"); env.ZOTERO_PLUGIN_X',
    ),
    envCase("const { NODE_ENV } = process.env"),
    envCase("function read(name: string) { return process.env[name] }"),
    envCase('import { env } from "cloudflare:workers"; env.ASSETS'),
    {
      ...envCase("process.env.PATH", { filename: "packages/other/script.ts" }),
      options: [
        {
          ...envOptions[0],
          exceptions: [{ key: "PATH", reason: "The shell sets it" }],
        },
      ],
    },
    {
      filename: resolve(
        import.meta.dirname,
        "__fixtures__/env-reads/consumer.ts",
      ),
      options: envOptions,
      code: 'import { STRING, ARRAY, OBJECT } from "./names.ts"; process.env[STRING]; ARRAY.map((name) => process.env[name]); process.env[OBJECT.one]',
    },
  ],
  invalid: [
    {
      filename: resolve(
        import.meta.dirname,
        "__fixtures__/env-reads/consumer.ts",
      ),
      options: envOptions,
      code: 'import { UNKNOWN } from "./names.ts"; process.env[UNKNOWN]',
      errors: [{ messageId: "unlisted", data: { name: "UNKNOWN" } }],
    },
    ...["process.env.UNKNOWN", "const { UNKNOWN } = process.env"].map(
      (code) => ({
        ...envCase(code),
        errors: [{ messageId: "unlisted", data: { name: "UNKNOWN" } }],
      }),
    ),
    {
      ...envCase('import { env } from "./env.ts"; env.UNKNOWN'),
      errors: [{ messageId: "unlisted", data: { name: "UNKNOWN" } }],
    },
    {
      ...envCase("process.env.PATH"),
      errors: [{ messageId: "unlisted", data: { name: "PATH" } }],
    },
    ...[
      'const NAME = "UNKNOWN"; process.env[NAME]',
      'const NAMES = ["A", "UNKNOWN"] as const; NAMES.map((name) => process.env[name])',
      'const NAMES = ["A", "UNKNOWN"] as const; process.env[NAMES[someIndex]]',
      'const NAMES = ["A", "UNKNOWN"] as const; for (const name of NAMES) process.env[name]',
      'const NAMES = { one: "A", two: "UNKNOWN" } as const; process.env[NAMES.two]',
      'function requiredEnv(name: string) { return process.env[name] } requiredEnv("UNKNOWN")',
      'import { loadEnv } from "vite"; const env = loadEnv("dev", ".", "ZOTERO_PLUGIN_"); env.UNKNOWN',
    ].map((code) => ({
      ...envCase(code),
      errors: [{ messageId: "unlisted", data: { name: "UNKNOWN" } }],
    })),
    ...[
      "function read(key: string) { return process.env[key] }",
      "process.env[getKey()]",
    ].map((code) => ({
      ...envCase(code),
      errors: [{ messageId: "nonconstant" }],
    })),
  ],
});
