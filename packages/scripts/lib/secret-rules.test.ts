import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyDirectives } from "./check-directives.ts";
import type { SecretRules } from "./secret-rules.ts";
import {
  Bindings,
  checkSecrets,
  SECRET_MESSAGES,
  SECRET_RULES,
} from "./secret-rules.ts";
import type { TsProgram, TsSession } from "./ts-program.ts";
import { openSession } from "./ts-program.ts";

const root = join(import.meta.dirname, "__fixtures__/secret-rules");
const workerEnv = join(root, "worker-env.d.ts");
const kernelEffect = resolve(
  import.meta.dirname,
  "../../plugin-kernel/src/effect.ts",
);

interface Case {
  readonly code: string;
  readonly rules: SecretRules;
  readonly file?: string;
}

const lists = {
  envSecrets: [
    "DATABASE_URL",
    "FORUM_SESSION",
    "FORUM_SESSION_SECRET",
    "GITHUB_TOKEN",
  ],
  envPublic: ["NODE_ENV", "SIGNING_PUBLIC_KEY", "PUBLIC_KEY"],
};
const sinkOptions = {
  allowedFiles: ["api-client.ts"],
  names: [
    "authorization",
    "proxy-authorization",
    "zotero-api-key",
    "x-api-key",
    "cookie",
  ],
  calls: ["setSecret", "bearerToken", "basicAuth"],
};

const source = (code: string, rules: SecretRules = { atSource: {} }) => ({
  code,
  rules,
});
const listed = (code: string) => source(code, { atSource: lists });
const beaconPublic = (code: string) =>
  source(code, { atSource: { envPublic: ["VITE_CF_BEACON_TOKEN"] } });
const beaconInBoth = (code: string) =>
  source(code, {
    atSource: {
      envSecrets: ["VITE_CF_BEACON_TOKEN"],
      envPublic: ["VITE_CF_BEACON_TOKEN"],
    },
  });
const beaconCases = [
  "interface ImportMetaEnv { readonly VITE_CF_BEACON_TOKEN: string }",
  "interface Config { readonly VITE_CF_BEACON_TOKEN: string }",
  "send(({ VITE_CF_BEACON_TOKEN }) => mail(VITE_CF_BEACON_TOKEN))",
  "const mail = (to: string, VITE_CF_BEACON_TOKEN: string) => to + VITE_CF_BEACON_TOKEN",
  'import { Schema } from "effect"; Schema.Struct({ VITE_CF_BEACON_TOKEN: Schema.String })',
];
const sink = (code: string) => source(code, { sink: sinkOptions });

const sourceValid: Case[] = [
  ...[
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
  ].map((code) => source(code)),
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
    "function f(e: Env) { return e.ASSETS }",
    'import { Redacted } from "effect"; function f(e: Env) { return Redacted.make(e.GITHUB_TOKEN) }',
    "interface Job { GITHUB_TOKEN: unknown } function f(e: Job) { return e.GITHUB_TOKEN }",
    "function f(e: Env) { const { ASSETS } = e; return ASSETS }",
    "const f = ({ ASSETS, DB }: Env) => [ASSETS, DB]",
    'function f(e: Pick<Env, "ASSETS">) { return e.ASSETS }',
    "function f({ GITHUB_TOKEN }: { readonly GITHUB_TOKEN: unknown }) { return GITHUB_TOKEN }",
    "import.meta.env.PUBLIC_KEY",
    "import.meta.env.MODE",
    "const { DEV } = import.meta.env",
    "interface Box<T> { readonly inner: T; readonly GITHUB_TOKEN: unknown } function f(e: Box<Env>) { return e.GITHUB_TOKEN }",
    "type Box<T> = { readonly inner: T; readonly GITHUB_TOKEN: unknown }; function f(e: Box<Env>) { return e.GITHUB_TOKEN }",
    "type Wrap<T> = { readonly inner: T; readonly GITHUB_TOKEN: unknown }; function f({ GITHUB_TOKEN }: Wrap<Env>) { return GITHUB_TOKEN }",
    "function f(e: Record<string, Env>) { return e.GITHUB_TOKEN }",
    "type Pick<T> = { readonly inner: T; readonly GITHUB_TOKEN: unknown }; function f(e: Pick<Env>) { return e.GITHUB_TOKEN }",
    "interface WorkerBindings { readonly DATABASE_URL: string; readonly SIGNING_PUBLIC_KEY: string }",
  ].map(listed),
  ...beaconCases.map(beaconPublic),
  ...[
    ...beaconCases,
    "process.env.VITE_CF_BEACON_TOKEN",
    "const { VITE_CF_BEACON_TOKEN } = import.meta.env",
  ].map(beaconInBoth),
  source("function f(e: Env) { return e.PUBLIC_KEY }", {
    atSource: { envSecrets: ["PUBLIC_KEY"], envPublic: ["PUBLIC_KEY"] },
  }),
  source("import.meta.url; import.meta.VITE_API_KEY"),
  {
    file: "api-client.ts",
    rules: { atSource: { allowedFiles: ["api-client.ts"] } },
    code: 'import { Redacted } from "effect"; headers["Zotero-API-Key"] = Redacted.value(apiKey)',
  },
];

const sourceInvalid: (Case & { readonly errors: string[] })[] = [
  {
    ...source(
      'import {env as bindings} from "cloudflare:workers"; const {AUTH_SECRET} = bindings',
    ),
    errors: ["wrap"],
  },
  { ...source("const config = env; config.API_KEY"), errors: ["wrap"] },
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
    "function read(env: ProcessEnv) { return env.DATABASE_URL }",
    "function read(env: NodeJS.ProcessEnv) { return env.DATABASE_URL }",
    "function read(env: Record<string, string | undefined>) { return env.DATABASE_URL }",
    "function read(env: Readonly<Record<string, string | undefined>>) { return env.DATABASE_URL }",
    "function read(env: ProcessEnv = {}) { return env.DATABASE_URL }",
    "function read(env: NodeJS.ProcessEnv = process.env) { return env.DATABASE_URL }",
    "function read(env: Record<string, string | undefined> = {}) { return env.DATABASE_URL }",
    "function read(env: Readonly<Record<string, string | undefined>> = {}) { return env.DATABASE_URL }",
    "function f(e: Env) { return e.FORUM_SESSION_SECRET }",
    "const f = (bindings: Cloudflare.Env) => bindings.GITHUB_TOKEN",
    "function f(e: Env) { const { FORUM_SESSION_SECRET } = e; return FORUM_SESSION_SECRET }",
    "function f(e: Env) { const { GITHUB_TOKEN: token } = e; return token }",
    'function f(e: Env) { const vars = e; return vars["FORUM_SESSION_SECRET"] }',
    "interface AppEnv extends Env { readonly EXTRA: string } function f(e: AppEnv) { return e.GITHUB_TOKEN }",
    "function f(c: { readonly env: Env }) { return c.env.GITHUB_TOKEN }",
    "function f(e?: Env) { return e?.GITHUB_TOKEN }",
    "interface Env { readonly GITHUB_TOKEN: unknown } function f(e: Env) { return e.GITHUB_TOKEN }",
    'import { env } from "cloudflare:workers"; function f(e = env) { return e.FORUM_SESSION_SECRET }',
    "const f = ({ FORUM_SESSION_SECRET }: Env) => FORUM_SESSION_SECRET",
    "function f({ GITHUB_TOKEN: token }: Cloudflare.Env) { return token }",
    'function f({ GITHUB_TOKEN = "" }: Env) { return GITHUB_TOKEN }',
    'import { env } from "cloudflare:workers"; function f({ GITHUB_TOKEN }: Env = env) { return GITHUB_TOKEN }',
    "const f = ({ env: { GITHUB_TOKEN } }: { readonly env: Env }) => GITHUB_TOKEN",
    'function f(e: Pick<Env, "GITHUB_TOKEN">) { return e.GITHUB_TOKEN }',
    "function f(e: Readonly<Env>) { return e.FORUM_SESSION_SECRET }",
    "function f(e: Partial<Env>) { return e.GITHUB_TOKEN }",
    "function f(e: Required<Env>) { return e.GITHUB_TOKEN }",
    "function f({ GITHUB_TOKEN }: Partial<Env>) { return GITHUB_TOKEN }",
    'function f(e: Omit<Env, "DB">) { return e.GITHUB_TOKEN }',
    'function f(e: Readonly<Pick<Env, "FORUM_SESSION_SECRET">>) { return e.FORUM_SESSION_SECRET }',
    "import.meta.env.GITHUB_TOKEN",
    "import.meta.env.VITE_FORUM_API_KEY",
    "const { VITE_FORUM_API_KEY } = import.meta.env",
    "const vars = import.meta.env; vars.VITE_FORUM_API_KEY",
  ].map((code) => ({ ...listed(code), errors: ["wrap"] })),
  ...[
    "import.meta.env.VITE_FORUM_API_KEY",
    "const { VITE_FORUM_API_KEY } = import.meta.env",
    "const vars = import.meta.env; vars.VITE_FORUM_API_KEY",
  ].map((code) => ({ ...source(code), errors: ["wrap"] })),
  {
    ...source("const key = process.env.ZOTERO_API_KEY"),
    errors: ["wrap"],
  },
  ...["annotate({})", "annotateKey({})", "check(Schema.isNonEmpty())"].map(
    (call) => ({
      ...source(
        `import { Schema } from "effect"; Schema.Struct({ token: Schema.String.${call} })`,
      ),
      errors: ["decode"],
    }),
  ),
  { ...source('env["AUTH_SECRET"]'), errors: ["wrap"] },
  {
    ...source("send(({ user, token }) => mail(user, token))"),
    errors: ["wrap"],
  },
  {
    ...source("send(({ resetToken: reset }) => mail(reset))"),
    errors: ["wrap"],
  },
  {
    ...source("const mail = (to: string, token: string) => to + token"),
    errors: ["wrap"],
  },
  {
    ...source(
      "const key = app.secretStorage.getSecret(name); start({ apiKey: key })",
    ),
    errors: ["wrap"],
  },
  {
    ...source("const key = ports.secrets.getSecret(name)?.trim() || null"),
    errors: ["wrap"],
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
    ...source(`import { Redacted } from "effect"; Redacted.make(${read})`),
    errors: ["wrap"],
  })),
  {
    ...source("interface WebConfig { readonly apiKey: string }"),
    errors: ["type"],
  },
  ...[
    "interface ImportMetaEnv { readonly VITE_CF_BEACON_TOKEN: string }",
    "interface Config { readonly VITE_CF_BEACON_TOKEN: string }",
  ].map((code) => ({ ...source(code), errors: ["type"] })),
  {
    ...listed(
      "interface ImportMetaEnv { readonly VITE_FORUM_API_KEY: string }",
    ),
    errors: ["type"],
  },
  {
    ...source("type Session = { refreshToken: string; userId: string }"),
    errors: ["type"],
  },
  {
    ...source(
      'import { Schema as S } from "effect"; S.Struct({ token: S.String })',
    ),
    errors: ["decode"],
  },
  {
    ...source(
      'import { Schema as S } from "effect"; S.Struct({ token: S.optionalKey(S.String) })',
    ),
    errors: ["decode"],
  },
  ...["NullOr", "UndefinedOr"].flatMap((wrapper) =>
    [
      `Schema.${wrapper}(Schema.RedactedFromValue(Schema.String))`,
      `Schema.optionalKey(Schema.${wrapper}(Schema.RedactedFromValue(Schema.String)))`,
    ].map((field) => ({
      ...source(
        `import { Schema } from "effect"; Schema.Struct({ token: ${field} })`,
      ),
      errors: ["decode"],
    })),
  ),
  {
    ...source(
      'import { Schema } from "effect"; Schema.Struct({ code_verifier: Schema.String })',
    ),
    errors: ["decode"],
  },
  {
    ...source(
      'import { Schema } from "effect"; settingsSlice({ "zotero.api-key": Schema.String }, { "zotero.api-key": "" })',
    ),
    errors: ["setting"],
  },
  {
    ...source(
      'import { Schema } from "effect"; settingsSlice({ apiKey: Schema.RedactedFromValue(Schema.String) }, {})',
    ),
    errors: ["setting"],
  },
  {
    ...source('import * as R from "effect/Redacted"; R.value(secret)'),
    errors: ["unwrap"],
  },
  {
    ...source(
      'import { Redacted } from "effect"; const { value } = Redacted; value(secret)',
    ),
    errors: ["unwrap"],
  },
  {
    file: "service.ts",
    rules: { atSource: { allowedFiles: ["api-client.ts"] } },
    code: 'import { Redacted } from "effect"; const same = Redacted.value(a) === Redacted.value(b)',
    errors: ["unwrap", "unwrap"],
  },
  {
    ...source('import {Secret} from "./effect-exports.ts"; Secret.value(key)'),
    errors: ["unwrap"],
  },
  {
    ...source('import {value} from "./effect-exports.ts"; value(key)'),
    errors: ["unwrap"],
  },
  {
    ...source(
      'import {Codec} from "./effect-exports.ts"; Codec.Struct({ apiKey: Codec.String })',
    ),
    errors: ["decode"],
  },
  {
    ...source(
      `import { Redacted } from ${JSON.stringify(kernelEffect)}; Redacted.value(key)`,
    ),
    errors: ["unwrap"],
  },
  {
    ...source(
      'import * as Kit from "./effect-exports.ts"; Kit.value(key); Kit.Secret.value(key)',
    ),
    errors: ["unwrap", "unwrap"],
  },
  {
    ...source(
      'import { Redacted } from "effect"; function f(Redacted: { value(x: unknown): unknown }) { return Redacted.value(1) }',
    ),
    errors: [],
  },
];

const sinkValid: Case[] = [
  ...[
    'const headers = { "Content-Type": "application/json" }',
    'const name = "Zotero-API-Key-Name"',
    'const pair = ["x-request-id", token]',
    'const headers = { "x-request-id": token }',
    'const headers = { ["x-request-id"]: token }',
    'storage.saveSecret("name", value)',
    "const { saveSecret } = storage",
    'storage.saveSecret?.("name", value)',
    "const held = { [authorization]: 1 }; read(reply.authorization)",
    "const line = `Content-Type: ${type}`; const note = `No cookie: ${why}`",
    'import { saveToken as token } from "./auth.ts"; token()',
    'type Headers = { authorization: string; "x-api-key": string }; type Name = "authorization"',
    'const label = "Authorization header"; const text = `cookie name: ${name}`',
  ].map(sink),
  source(
    'const headers = { Authorization: token }; storage.setSecret("name", value); const name = "authorization"',
    { sink: {} },
  ),
  {
    file: "api-client.ts",
    rules: { sink: sinkOptions },
    code: 'const headers = { Authorization: token }; storage.setSecret("name", value); const name = "authorization"',
  },
];

const sinkInvalid: Case[] = [
  "const headers = { Authorization: token }",
  'const headers = { "proxy-authorization": token }',
  'const name = "zotero-api-key"',
  "const name = `X-API-Key`",
  'send("cookie")',
  'const headers = [["Authorization", token]]',
  'const headers = { ["X-API-Key"]: key }',
  'storage["setSecret"](name, value)',
  "const { setSecret } = storage",
  "const { setSecret: store } = storage",
  'storage.setSecret?.("name", value)',
  'storage?.setSecret("name", value)',
  "const store = storage.bearerToken",
  "headers.Authorization = token",
  "const line = `Authorization: Bearer ${token}`",
  'const line = "AUTHORIZATION: basic " + token',
  'headers["Authorization"] = token',
  'const { "setSecret": store } = storage',
  'const name = "authorization" as "authorization"',
  'import { bearerToken as token } from "./auth.ts"; token()',
  'import { basicAuth } from "./auth.ts"; basicAuth()',
].map(sink);

const directiveCases = {
  nextLine: `// zotlit-check-disable-next-line secret-sink -- a log label
const name = "authorization";
const other = "cookie";`,
  block: `/* zotlit-check-disable secret-sink -- the header names of a test double */
const a = "authorization";
const b = "cookie";
/* zotlit-check-enable secret-sink */
const c = "x-api-key";`,
  open: `/* zotlit-check-disable secret-sink, secret-at-source -- a fixture */
const a = "authorization";
const key = process.env.ZOTERO_API_KEY;`,
  bad: `// zotlit-check-disable-next-line secret-sink
const a = "authorization";
// zotlit-check-disable-next-line secret-snk -- a typo
const b = "authorization";
// zotlit-check-disable-next-line secret-sink -- nothing here
const c = 1;
/* zotlit-check-enable secret-sink */
// zotlit-check-disabled secret-sink -- a wrong word
// zotlit-check-disable-next-line -- no rule`,
};

const messageKey = new Map<string, string>(
  Object.entries(SECRET_MESSAGES).map(([key, text]) => [text, key]),
);

let session: TsSession;
let program: TsProgram;
let bindings: Bindings;
const files = new Map<Case, string>();

const all: Case[] = [
  ...sourceValid,
  ...sourceInvalid,
  ...sinkValid,
  ...sinkInvalid,
];

beforeAll(() => {
  const overlay: Record<string, string> = {};
  all.forEach((entry, index) => {
    const file = join(root, entry.file ?? `case-${index}.ts`);
    files.set(entry, file);
    // export {} makes each case a module, so that cases share no global name.
    overlay[file] = `${entry.code}\nexport {};\n`;
  });
  for (const [name, code] of Object.entries(directiveCases))
    overlay[join(root, `directive-${name}.ts`)] = `${code}\nexport {};\n`;
  session = openSession(root);
  program = session.program(
    [workerEnv, ...Object.keys(overlay)],
    {
      target: "es2025",
      lib: ["es2025"],
      module: "esnext",
      moduleResolution: "bundler",
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      allowImportingTsExtensions: true,
      types: [],
    },
    overlay,
  );
  bindings = new Bindings(program);
}, 60_000);

afterAll(() => {
  program[Symbol.dispose]();
  session[Symbol.dispose]();
});

function findings(entry: Case) {
  const file = files.get(entry)!;
  const source = program.sourceFile(file);
  if (!source) throw new Error(`no source file ${file}`);
  return checkSecrets(source, bindings, { rules: entry.rules, root });
}
const keys = (entry: Case) =>
  findings(entry).map(({ message }) => messageKey.get(message));

describe("secret-at-source", () => {
  it.each(sourceValid.map((entry) => [entry.code, entry] as const))(
    "passes %s",
    (_, entry) => {
      expect(keys(entry)).toEqual([]);
    },
  );
  it.each(sourceInvalid.map((entry) => [entry.code, entry] as const))(
    "reports %s",
    (_, entry) => {
      expect(keys(entry)).toEqual(entry.errors);
    },
  );
});

describe("secret-sink", () => {
  it.each(sinkValid.map((entry) => [entry.code, entry] as const))(
    "passes %s",
    (_, entry) => {
      expect(keys(entry)).toEqual([]);
    },
  );
  it.each(sinkInvalid.map((entry) => [entry.code, entry] as const))(
    "reports %s",
    (_, entry) => {
      expect(keys(entry)).toEqual(["sink"]);
    },
  );
});

describe("directives", () => {
  const known = new Set<string>(SECRET_RULES);
  const run = (name: keyof typeof directiveCases) => {
    const file = join(root, `directive-${name}.ts`);
    const source = program.sourceFile(file)!;
    const found = checkSecrets(source, bindings, {
      rules: { atSource: {}, sink: sinkOptions },
      root,
    });
    return applyDirectives(source, found, known).map(
      ({ line, rule, message }) => ({ line, rule, message }),
    );
  };

  it("turns off one rule on the next line", () => {
    expect(run("nextLine")).toEqual([
      expect.objectContaining({ line: 3, rule: "secret-sink" }),
    ]);
  });

  it("turns off a rule from disable to enable", () => {
    expect(run("block")).toEqual([
      expect.objectContaining({ line: 5, rule: "secret-sink" }),
    ]);
  });

  it("turns off each named rule to the end of the file without an enable", () => {
    expect(run("open")).toEqual([]);
  });

  it("reports a missing reason, an unknown rule, an unused directive and a malformed one", () => {
    expect(run("bad")).toEqual([
      {
        line: 1,
        rule: "directive",
        message:
          'Give the reason after " -- ": zotlit-check-disable-next-line secret-sink -- <reason>.',
      },
      expect.objectContaining({ line: 2, rule: "secret-sink" }),
      {
        line: 3,
        rule: "directive",
        message:
          "zotlit-check knows no rule secret-snk; its rules are secret-at-source, secret-sink.",
      },
      expect.objectContaining({ line: 4, rule: "secret-sink" }),
      {
        line: 5,
        rule: "directive",
        message:
          "zotlit-check-disable-next-line secret-sink turns off no finding on the next line; remove it.",
      },
      {
        line: 7,
        rule: "directive",
        message:
          "zotlit-check-enable secret-sink closes no zotlit-check-disable secret-sink.",
      },
      {
        line: 8,
        rule: "directive",
        message:
          "Write a directive as zotlit-check-disable-next-line, zotlit-check-disable or zotlit-check-enable: zotlit-check-disabled secret-sink -- a wrong word",
      },
      {
        line: 9,
        rule: "directive",
        message: "Name the rule that zotlit-check-disable-next-line turns off.",
      },
    ]);
  });
});
