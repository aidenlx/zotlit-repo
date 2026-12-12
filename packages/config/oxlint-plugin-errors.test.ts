import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noEffectDie,
  noEffectOrDie,
  noExistsCheckBeforeFileOp,
  noThrowInEffect,
} from "./oxlint-plugin-errors.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const effect = 'import { Effect } from "effect";';
const wrapper = 'import { Effect } from "@zotlit/plugin-kernel/effect.ts";';
const die = [{ messageId: "effectDie" }];
const orDie = [{ messageId: "effectOrDie" }];
const thrown = [{ messageId: "effectThrow" }];

tester.run("no-effect-die", noEffectDie, {
  valid: [
    `${effect} const e = Effect.fail(new Error("x"));`,
    `${effect} const e = Effect.succeed(1).pipe(cannotFail("encoding plain data cannot fail"));`,
    'const Effect = { die: () => 1 }; Effect.die("x");',
    'import { die } from "./die.ts"; die("x");',
  ],
  invalid: [
    { code: `${effect} Effect.die(new Error("x"));`, errors: die },
    { code: `${effect} Effect.dieMessage("x");`, errors: die },
    {
      code: `${wrapper} Effect.die("x");`,
      filename: join(
        import.meta.dirname,
        "__fixtures__/workspace/packages/plugin-kernel/src/probe.ts",
      ),
      errors: die,
    },
    {
      code: 'import * as Effect from "effect/Effect"; Effect.die("x");',
      errors: die,
    },
    {
      code: 'import { Effect as E } from "effect"; E.die("x");',
      errors: die,
    },
    {
      code: `${effect} effect.pipe(Effect.catch(Effect.die));`,
      errors: die,
    },
  ],
});

tester.run("no-effect-or-die", noEffectOrDie, {
  valid: [
    `${effect} effect.pipe(Effect.mapError(toFailure));`,
    `${effect} effect.pipe(cannotFail("the key is a literal"));`,
    "effect.orDie();",
    "const Effect = { orDie: () => 1 }; Effect.orDie();",
  ],
  invalid: [
    { code: `${effect} effect.pipe(Effect.orDie);`, errors: orDie },
    { code: `${effect} Effect.orDie(effect);`, errors: orDie },
    { code: `${effect} Effect.orDieWith(effect, f);`, errors: orDie },
    {
      code: 'import { Layer } from "effect"; layer.pipe(Layer.orDie);',
      errors: orDie,
    },
    {
      code: 'import { Stream } from "effect"; stream.pipe(Stream.orDie);',
      errors: orDie,
    },
  ],
});

tester.run("no-throw-in-effect", noThrowInEffect, {
  valid: [
    `${effect} Effect.gen(function* () { return yield* Effect.fail(new Error("x")); });`,
    `${effect} Effect.gen(function* () { const parse = () => { throw new Error("x"); }; return parse; });`,
    `${effect} Effect.try({ try: () => { throw new Error("x"); }, catch: toFailure });`,
    `${effect} Effect.tryPromise({ try: async () => { throw new Error("x"); }, catch: toFailure });`,
    "function parse() { throw new Error('x'); }",
    "const run = () => { throw new Error('x'); };",
    "array.map(() => { throw new Error('x'); });",
  ],
  invalid: [
    {
      code: `${effect} Effect.gen(function* () { throw new Error("x"); });`,
      errors: thrown,
    },
    {
      code: `${effect} const f = Effect.fn("f")(function* () { throw new Error("x"); });`,
      errors: thrown,
    },
    {
      code: `${effect} const f = Effect.fnUntraced(function* () { throw new Error("x"); });`,
      errors: thrown,
    },
    {
      code: `${effect} Effect.sync(() => { throw new Error("x"); });`,
      errors: thrown,
    },
    {
      code: `${effect} effect.pipe(Effect.map((value) => { if (!value) throw new Error("x"); return value; }));`,
      errors: thrown,
    },
    {
      code: `${effect} effect.pipe(Effect.flatMap(() => { throw new Error("x"); }));`,
      errors: thrown,
    },
    {
      code: `${effect} effect.pipe(Effect.tap(() => { throw new Error("x"); }));`,
      errors: thrown,
    },
    {
      code: `${effect} Effect.promise(async () => { throw new Error("x"); });`,
      errors: thrown,
    },
  ],
});

const checked = [{ messageId: "checkBeforeOperation" }];
const nodeFs =
  'import { access, existsSync, mkdirSync, readFile, readFileSync, rm, stat, writeFile } from "node:fs/promises";';

tester.run("no-exists-check-before-file-op", noExistsCheckBeforeFileOp, {
  valid: [
    `${nodeFs} const info = await stat(path); await readFile(path);`,
    `${nodeFs} if (existsSync(a)) await writeFile(b, text);`,
    "return adapter.exists(path);",
    "const found = yield* fs.exists(path); return found;",
    `${nodeFs} async function f() { try { await access(p); } catch { log(); } await rm(q); }`,
    "if (Option.exists(next, isNone)) remove(next);",
    'try { await adapter.read(path); } catch (error) { if (!isErrno(error, "ENOENT")) throw error; }',
    // A store that is no file system.
    "if (await store.exists(key)) return store.read(key);",
    "if (driver.exists(file)) driver.open(file);",
    "function exists(p) { return true; } if (exists(p)) readFile(p);",
    // The operation's path is another binding with the same name.
    "async function f(path, others) { if (await adapter.exists(path)) for (const path of others) await adapter.remove(path); }",
    // A helper that returns the check as a value.
    "const fileExists = (path) => fs.exists(path).pipe(Effect.orElseSucceed(() => false));",
    "const isOlder = Effect.fnUntraced(function* (path) { const info = yield* fs.stat(path).pipe(Effect.asSome); const mtime = Option.flatMap(info, ({ mtime }) => mtime); if (Option.isNone(mtime)) return false; return now() - mtime.value > 1; });",
  ],
  invalid: [
    {
      code: `${nodeFs} if (existsSync(path)) await readFile(path);`,
      errors: checked,
    },
    {
      code: "if (!(await adapter.exists(dir))) await adapter.mkdir(dir);",
      errors: checked,
    },
    {
      code: "function* f() { if (yield* fs.exists(file.path)) return; yield* fs.writeFileString(file.path, text); }",
      errors: checked,
    },
    {
      code: "const there = await vault.adapter.exists(note); if (there) { await vault.adapter.remove(note); }",
      errors: checked,
    },
    {
      code: 'import { existsSync, mkdirSync } from "node:fs"; existsSync(dest) || mkdirSync(dest);',
      errors: checked,
    },
    {
      code: "import { readFileSync, statSync } from \"fs\"; const content = statSync(p, { throwIfNoEntry: false }) ? readFileSync(p, 'utf8') : '';",
      errors: checked,
    },
    {
      code: "fs.exists(path).pipe(Effect.flatMap((there) => there ? Effect.void : fs.makeDirectory(path)));",
      errors: checked,
    },
    {
      code: "Effect.if(fs.exists(path), { onTrue: () => fs.remove(path), onFalse: () => Effect.void });",
      errors: checked,
    },
    {
      code: "if (fs.existsSync(join(root, name))) fs.renameSync(join(root, name), next);",
      errors: checked,
    },
    {
      code: "import { existsSync, readFileSync } from \"node:fs\"; const ok = existsSync(p); return ok ? readFileSync(p, 'utf8') : null;",
      errors: checked,
    },
    {
      code: `${nodeFs} async function f() { try { await access(p); } catch { return; } await rm(p); }`,
      errors: checked,
    },
    { code: `${nodeFs} access(p).then(() => readFile(p));`, errors: checked },
    // Through .catch, .then, Effect.option and pipe.
    {
      code: 'import { mkdir, stat } from "node:fs/promises"; const info = await stat(p).catch(() => undefined); if (!info) await mkdir(p);',
      errors: checked,
    },
    {
      code: 'import { access, mkdir } from "node:fs/promises"; if (!(await access(p).then(() => true, () => false))) await mkdir(p);',
      errors: checked,
    },
    {
      code: "function* f() { const info = yield* Effect.option(fs.stat(p)); if (Option.isNone(info)) yield* fs.makeDirectory(p); }",
      errors: checked,
    },
    {
      code: "pipe(fs.exists(p), Effect.flatMap((there) => there ? Effect.void : fs.makeDirectory(p)));",
      errors: checked,
    },
    // A property of the stat result.
    {
      code: 'import { readFile, stat } from "node:fs/promises"; const info = await stat(p); if (info.isFile()) return readFile(p, "utf8");',
      errors: checked,
    },
    {
      code: '(await adapter.stat(p))?.type === "file" ? adapter.read(p) : null;',
      errors: checked,
    },
    // A renamed import, a literal path and a computed member.
    {
      code: 'import { existsSync as present, readFileSync } from "node:fs"; if (present(p)) readFileSync(p);',
      errors: checked,
    },
    {
      code: 'import { existsSync, mkdirSync } from "node:fs"; if (!existsSync("zotlit-cache")) mkdirSync("zotlit-cache");',
      errors: checked,
    },
    {
      code: 'if (await adapter["exists"](p)) await adapter.remove(p);',
      errors: checked,
    },
    {
      code: 'import * as fsp from "node:fs/promises"; if (await fsp.stat(p).catch(() => null)) await fsp.rm(p);',
      errors: checked,
    },
  ],
});
