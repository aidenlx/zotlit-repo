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
const rule = boundaries.rules["secret-at-source"];
const error = (messageId: string) => [{ messageId }];
const lists = [
  {
    envSecrets: [
      "DATABASE_URL",
      "FORUM_SESSION",
      "FORUM_SESSION_SECRET",
      "GITHUB_TOKEN",
    ],
    envPublic: ["NODE_ENV", "SIGNING_PUBLIC_KEY", "PUBLIC_KEY"],
  },
];

tester.run("secret-at-source", rule, {
  valid: [
    'import { Redacted as R } from "effect"; R.make(env.API_KEY)',
    'import { Redacted } from "effect"; Redacted.make(process.env.ZOTERO_API_KEY)',
    "env.DEPLOY_LINE",
    'import { Redacted } from "effect"; send(({ user, token }) => mail(user, Redacted.make(token)))',
    'import { Redacted } from "effect"; (to: string, token: Redacted.Redacted<string>) => to',
    'import { Schema } from "effect"; Schema.Struct({ token: Schema.RedactedFromValue(Schema.String) })',
    'import { Schema } from "effect"; Schema.Struct({ token: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)) })',
    'import { Schema } from "effect"; Schema.Struct({ id_token: Schema.optional(Schema.RedactedFromValue(Schema.String)) })',
    'import { Schema } from "effect"; Schema.Struct({ token: Schema.RedactedFromValue(Schema.String).annotate({}).annotateKey({}) })',
    "send(({ cacheKey }) => cacheKey); (key: string) => key",
    'import { Effect } from "effect"; const { secret } = Effect.runSync(settings)',
    'import { Redacted } from "effect"; Redacted.make(app.secretStorage.getSecret(name))',
    'import { Redacted } from "effect"; Redacted.make(app?.secretStorage.getSecret(name))',
    'import { Redacted } from "effect"; interface Config { readonly apiKey: Redacted.Redacted<string>; readonly keySecretName: string }',
    'import { Schema } from "effect"; settingsSlice({ "zotero.language": Schema.String }, {})',
    "env.DATABASE_URL",
    ...[
      'import { Redacted } from "effect"; Redacted.make(env.DATABASE_URL)',
      "process.env.NODE_ENV",
      "const { NODE_ENV } = process.env",
      "env.SIGNING_PUBLIC_KEY",
      "process.exit(process.argv.length); env.NODE_ENV.trim()",
      "function run(env: Job) { return env.meter }",
      "interface Env { DB: D1Database } function fetch(env: Env) { return env.DB }",
      "interface QueryJobEnv { DB: D1Database } function run(env: QueryJobEnv) { return env.DB }",
      "function f(env: WorkerEnv) { return env.DB; }",
      "function f(env: WorkerEnv) { return env.PUBLIC_KEY; }",
      'import { Redacted } from "effect"; function f(env: WorkerEnv) { return Redacted.make(env.GITHUB_TOKEN); }',
      'import { env } from "cloudflare:workers"; env.ASSETS',
      "process.env.UNKNOWN",
      "process.env.PUBLIC_KEY",
      "process.env.CI",
      "const { CI } = process.env",
      "const vars = process.env; vars.CI",
      'import { env } from "node:process"; env.CI',
      'import { env } from "./env.ts"; env.ASSETS',
      "function read(env = process.env) { return env.CI }",
      "const env = settings(); env.API_KEY",
    ].map((code) => ({ options: lists, code })),
    {
      filename: resolve(
        import.meta.dirname,
        "../web-library/src/api-client.ts",
      ),
      options: [{ use: ["packages/web-library/src/api-client.ts"] }],
      code: 'import { Redacted } from "effect"; headers["Zotero-API-Key"] = Redacted.value(apiKey)',
    },
  ],
  invalid: [
    {
      code: 'import {env as bindings} from "cloudflare:workers"; const {AUTH_SECRET} = bindings',
      errors: error("wrap"),
    },
    { code: "const config = env; config.API_KEY", errors: error("wrap") },
    ...[
      "env.DATABASE_URL",
      "const { DATABASE_URL } = env",
      "function f(env: WorkerEnv) { return env.GITHUB_TOKEN; }",
      "function f(env: WorkerEnv) { return env.FORUM_SESSION; }",
      'import { env } from "cloudflare:workers"; env.FORUM_SESSION_SECRET',
      'import { env } from "cloudflare:workers"; env.SOME_NEW_TOKEN',
      "process.env.NEW_TOKEN",
      "process.env.GITHUB_TOKEN",
      "env.API_KEY",
    ].map((code) => ({
      options: lists,
      code,
      errors: error("wrap"),
    })),
    ...[
      "function read(env: ProcessEnv) { return env.DATABASE_URL }",
      "function read(env: NodeJS.ProcessEnv) { return env.DATABASE_URL }",
      "function read(env: Record<string, string | undefined>) { return env.DATABASE_URL }",
      "function read(env: Readonly<Record<string, string | undefined>>) { return env.DATABASE_URL }",
      "function read(env: ProcessEnv = {}) { return env.DATABASE_URL }",
      "function read(env: NodeJS.ProcessEnv = process.env) { return env.DATABASE_URL }",
      "function read(env: Record<string, string | undefined> = {}) { return env.DATABASE_URL }",
      "function read(env: Readonly<Record<string, string | undefined>> = {}) { return env.DATABASE_URL }",
    ].map((code) => ({ options: lists, code, errors: error("wrap") })),
    { code: "const key = process.env.ZOTERO_API_KEY", errors: error("wrap") },
    ...["annotate({})", "annotateKey({})", "check(Schema.isNonEmpty())"].map(
      (call) => ({
        code: `import { Schema } from "effect"; Schema.Struct({ token: Schema.String.${call} })`,
        errors: error("decode"),
      }),
    ),
    { code: 'env["AUTH_SECRET"]', errors: error("wrap") },
    {
      code: "send(({ user, token }) => mail(user, token))",
      errors: error("wrap"),
    },
    {
      code: "send(({ resetToken: reset }) => mail(reset))",
      errors: error("wrap"),
    },
    {
      code: "const mail = (to: string, token: string) => to + token",
      errors: error("wrap"),
    },
    {
      code: "const key = app.secretStorage.getSecret(name); start({ apiKey: key })",
      errors: error("wrap"),
    },
    {
      code: "const key = ports.secrets.getSecret(name)?.trim() || null",
      errors: error("wrap"),
    },
    ...[
      'process.env.ZOTERO_API_KEY ?? ""',
      'env.API_KEY || ""',
      "ready && env.API_KEY",
      "env.API_KEY!",
      "env.API_KEY.trim()",
      "secrets.getSecret(name)?.trim()",
      'secrets.getSecret(name) ?? ""',
      'secrets.getSecret(name)?.trim() ?? ""',
    ].map((read) => ({
      code: `import { Redacted } from "effect"; Redacted.make(${read})`,
      errors: error("wrap"),
    })),
    {
      code: "interface WebConfig { readonly apiKey: string }",
      errors: error("type"),
    },
    {
      code: "type Session = { refreshToken: string; userId: string }",
      errors: error("type"),
    },
    {
      code: 'import { Schema as S } from "effect"; S.Struct({ token: S.String })',
      errors: error("decode"),
    },
    {
      code: 'import { Schema as S } from "effect"; S.Struct({ token: S.optionalKey(S.String) })',
      errors: error("decode"),
    },
    ...["NullOr", "UndefinedOr"].flatMap((wrapper) =>
      [
        `Schema.${wrapper}(Schema.RedactedFromValue(Schema.String))`,
        `Schema.optionalKey(Schema.${wrapper}(Schema.RedactedFromValue(Schema.String)))`,
      ].map((field) => ({
        code: `import { Schema } from "effect"; Schema.Struct({ token: ${field} })`,
        errors: error("decode"),
      })),
    ),
    {
      code: 'import { Schema } from "effect"; Schema.Struct({ code_verifier: Schema.String })',
      errors: error("decode"),
    },
    {
      code: 'import { Schema } from "effect"; settingsSlice({ "zotero.api-key": Schema.String }, { "zotero.api-key": "" })',
      errors: error("setting"),
    },
    {
      code: 'import { Schema } from "effect"; settingsSlice({ apiKey: Schema.RedactedFromValue(Schema.String) }, {})',
      errors: error("setting"),
    },
    {
      code: 'import * as R from "effect/Redacted"; R.value(secret)',
      errors: error("unwrap"),
    },
    {
      code: 'import { Redacted } from "effect"; const { value } = Redacted; value(secret)',
      errors: error("unwrap"),
    },
    {
      filename: resolve(
        import.meta.dirname,
        "../plugin-services/src/obsidian/library-source/service.ts",
      ),
      options: [{ use: ["packages/web-library/src/api-client.ts"] }],
      code: 'import { Redacted } from "effect"; const same = Redacted.value(a) === Redacted.value(b)',
      errors: [{ messageId: "unwrap" }, { messageId: "unwrap" }],
    },
  ].map((entry) => ({ filename: "test.ts", ...entry })),
});

tester.run("secret-at-source", rule, {
  valid: [],
  invalid: [
    {
      filename: resolve(import.meta.dirname, "consumer.ts"),
      code: 'import {Secret} from "./__fixtures__/boundaries/effect-exports.ts"; Secret.value(key)',
      errors: error("unwrap"),
    },
    {
      filename: resolve(import.meta.dirname, "consumer.ts"),
      code: 'import {value} from "./__fixtures__/boundaries/effect-exports.ts"; value(key)',
      errors: error("unwrap"),
    },
    {
      filename: resolve(import.meta.dirname, "consumer.ts"),
      code: 'import {Codec} from "./__fixtures__/boundaries/effect-exports.ts"; Codec.Struct({ apiKey: Codec.String })',
      errors: error("decode"),
    },
    {
      filename: resolve(
        import.meta.dirname,
        "__fixtures__/workspace/packages/plugin-kernel/src/consumer.ts",
      ),
      code: 'import { Redacted } from "@zotlit/plugin-kernel/effect.ts"; Redacted.value(key)',
      errors: error("unwrap"),
    },
  ],
});

const sinkRule = boundaries.rules["secret-sink"];
const sinkOptions = [
  {
    use: ["packages/web-library/src/api-client.ts"],
    names: [
      "authorization",
      "proxy-authorization",
      "zotero-api-key",
      "x-api-key",
      "cookie",
    ],
    calls: ["setSecret", "bearerToken", "basicAuth"],
  },
];
const sinkValid = (code: string) => ({
  code,
  filename: "test.ts",
  options: sinkOptions,
});
const sinkInvalid = (code: string) => ({
  ...sinkValid(code),
  errors: error("sink"),
});

tester.run("secret-sink", sinkRule, {
  valid: [
    sinkValid('const headers = { "Content-Type": "application/json" }'),
    sinkValid('const name = "Zotero-API-Key-Name"'),
    sinkValid('const pair = ["x-request-id", token]'),
    sinkValid('const headers = { "x-request-id": token }'),
    sinkValid('const headers = { ["x-request-id"]: token }'),
    sinkValid('storage.saveSecret("name", value)'),
    sinkValid("const { saveSecret } = storage"),
    sinkValid('storage.saveSecret?.("name", value)'),
    sinkValid("const held = { [authorization]: 1 }; read(reply.authorization)"),
    sinkValid(
      "const line = `Content-Type: ${type}`; const note = `No cookie: ${why}`",
    ),
    sinkValid('import { saveToken as token } from "./auth.ts"; token()'),
    sinkValid(
      'type Headers = { authorization: string; "x-api-key": string }; type Name = "authorization"',
    ),
    sinkValid(
      'const label = "Authorization header"; const text = `cookie name: ${name}`',
    ),
    {
      ...sinkValid(
        'const headers = { Authorization: token }; storage.setSecret("name", value); const name = "authorization"',
      ),
      options: [],
    },
    {
      code: 'const headers = { Authorization: token }; storage.setSecret("name", value); const name = "authorization"',
      filename: "test.ts",
    },
    {
      code: 'const headers = { Authorization: token }; storage.setSecret("name", value); const name = "authorization"',
      filename: resolve(
        import.meta.dirname,
        "../web-library/src/api-client.ts",
      ),
      options: sinkOptions,
    },
  ],
  invalid: [
    sinkInvalid("const headers = { Authorization: token }"),
    sinkInvalid('const headers = { "proxy-authorization": token }'),
    sinkInvalid('const name = "zotero-api-key"'),
    sinkInvalid("const name = `X-API-Key`"),
    sinkInvalid('send("cookie")'),
    sinkInvalid('const headers = [["Authorization", token]]'),
    sinkInvalid('const headers = { ["X-API-Key"]: key }'),
    sinkInvalid('storage["setSecret"](name, value)'),
    sinkInvalid("const { setSecret } = storage"),
    sinkInvalid("const { setSecret: store } = storage"),
    sinkInvalid('storage.setSecret?.("name", value)'),
    sinkInvalid('storage?.setSecret("name", value)'),
    sinkInvalid("const store = storage.bearerToken"),
    sinkInvalid("headers.Authorization = token"),
    sinkInvalid("const line = `Authorization: Bearer ${token}`"),
    sinkInvalid('const line = "AUTHORIZATION: basic " + token'),
    sinkInvalid('headers["Authorization"] = token'),
    sinkInvalid('const { "setSecret": store } = storage'),
    sinkInvalid('const name = "authorization" as "authorization"'),
    sinkInvalid('import { bearerToken as token } from "./auth.ts"; token()'),
    sinkInvalid('import { basicAuth } from "./auth.ts"; basicAuth()'),
  ],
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
