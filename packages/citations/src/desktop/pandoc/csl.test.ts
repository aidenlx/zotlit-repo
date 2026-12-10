import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem, Layer, Option, PlatformError } from "effect";
import { TestClock } from "effect/testing";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";

import "#__fixtures__/dom-parser.ts";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { describe, expect } from "vitest";

import {
  stringContaining,
  stringMatching,
} from "@zotlit/shared/__fixtures__/matchers";

import type { CslResponse } from "./csl.ts";
import {
  CSL_COMMAND,
  materializeCslStyle,
  resolveCslStyle as resolveStyleEffect,
} from "./csl.ts";
import { resolveInstalledStyle } from "./styles.ts";

import { CONTRACT_VERSION } from "#core/pandoc/contract.ts";

const deniedReads = new Set<string>();

const deniedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (fs) =>
    FileSystem.make({
      ...fs,
      readFile: (path) =>
        deniedReads.has(basename(path))
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "readFile",
                pathOrDescriptor: path,
              }),
            )
          : fs.readFile(path),
    }),
  ),
).pipe(Layer.provide(NodeFileSystem.layer));
const resolveCslStyle = (...args: Parameters<typeof resolveStyleEffect>) =>
  resolveStyleEffect(...args).pipe(Effect.provide(deniedFileSystem));

const PARENT = "http://www.zotero.org/styles/journal";
const DEPENDENT = "http://www.zotero.org/styles/journal-german";
const BROKEN_DEPENDENT = "http://www.zotero.org/styles/journal-broken";
const MISSING = "http://www.zotero.org/styles/uninstalled";

describe("zotlit:csl", () => {
  effectIt.effect("answers a materialized file for an independent style", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );

      const response = yield* zotero.csl(PARENT);

      expect(response).toEqual({
        contractVersion: CONTRACT_VERSION,
        command: CSL_COMMAND,
        styleId: PARENT,
        path: stringMatching(/\.csl$/),
        title: PARENT,
      });
      const file = yield* Effect.promise(() =>
        readFile(pathOf(response), "utf8"),
      );
      expect(file).toContain(`<id>${PARENT}</id>`);
    }),
  );

  effectIt.effect(
    "names the independent parent a dependent style resolved through",
    () =>
      Effect.gen(function* () {
        const zotero = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );

        const response = yield* zotero.csl(DEPENDENT);

        expect(response).toMatchObject({
          styleId: DEPENDENT,
          parentId: PARENT,
        });
        const xml = yield* Effect.promise(() =>
          readFile(pathOf(response), "utf8"),
        );
        expect(xml).toContain(`<id>${PARENT}</id>`);
        expect(xml).toContain('default-locale="de-DE"');
      }),
  );

  effectIt.effect(
    "answers one path for identical content and another for changed content",
    () =>
      Effect.gen(function* () {
        const zotero = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );

        const csl = yield* zotero.csl(PARENT);
        const first = pathOf(csl);
        const sameCsl = yield* zotero.csl(PARENT);
        expect(pathOf(sameCsl)).toBe(first);

        yield* Effect.promise(() =>
          zotero.writeStyle("journal.csl", {
            id: PARENT,
            body: '<bibliography><layout><text value="revised"/></layout></bibliography>',
            hidden: true,
          }),
        );

        const revisedCsl = yield* zotero.csl(PARENT);
        expect(pathOf(revisedCsl)).not.toBe(first);
      }),
  );

  effectIt.effect("restamps a materialized style with TestClock time", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = yield* materializeCslStyle("<style/>", directory);
      yield* fs.utimes(path, 0, 0);
      yield* TestClock.setTime(1_800_000_000_000);
      const materializeCslStyleResult = yield* materializeCslStyle(
        "<style/>",
        directory,
      );
      expect(materializeCslStyleResult).toBe(path);
      expect(Option.getOrThrow((yield* fs.stat(path)).mtime).getTime()).toBe(
        1_800_000_000_000,
      );
      const directoryResult = yield* fs.readDirectory(directory);
      expect(directoryResult).toEqual([basename(path)]);
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  effectIt.effect("never exposes a partial file to a concurrent run", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );

      const responses = yield* Effect.all(
        Array.from({ length: 8 }, () => zotero.csl(DEPENDENT)),
        { concurrency: "unbounded" },
      );

      const paths = new Set(responses.map(pathOf));
      expect(paths.size).toBe(1);
      const [path] = paths;
      const file = yield* Effect.promise(() => readFile(path!, "utf8"));
      expect(file).toContain("</style>");
      const readdirResult = yield* Effect.promise(() =>
        readdir(dirname(path!)),
      );
      expect(readdirResult).toEqual([basename(path!)]);
    }),
  );

  effectIt.effect("reports an uninstalled requested style", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );

      const csl = yield* zotero.csl(MISSING);
      expect(csl).toEqual({
        contractVersion: CONTRACT_VERSION,
        command: CSL_COMMAND,
        errors: [
          {
            code: "style-missing",
            styleId: MISSING,
            message: stringContaining(MISSING),
          },
        ],
      });
    }),
  );

  effectIt.effect("reports an uninstalled independent parent", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        zotero.writeStyle("orphan.csl", {
          id: "http://www.zotero.org/styles/orphan",
          parentId: MISSING,
        }),
      );

      const csl = yield* zotero.csl("http://www.zotero.org/styles/orphan");
      expect(csl).toMatchObject({
        errors: [{ code: "parent-missing", parentId: MISSING }],
      });
    }),
  );

  effectIt.effect("reports a CSL file that refuses to be read", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      deniedReads.add("journal.csl");

      const csl = yield* zotero.csl(DEPENDENT);
      expect(csl).toMatchObject({
        errors: [{ code: "style-unreadable", styleId: DEPENDENT }],
      });
    }),
  );

  effectIt.effect("reports content that is no standalone CSL style", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        zotero.writeCsl(
          "broken.csl",
          `<?xml version="1.0"?><style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info><id>${MISSING}</id></info><bibliography><layout><text value="x"/></bibliography></style>`,
        ),
      );

      const csl = yield* zotero.csl(MISSING);
      expect(csl).toMatchObject({
        errors: [{ code: "style-invalid", styleId: MISSING }],
      });
    }),
  );

  effectIt.effect(
    "reports a dependent style whose own file is no CSL style",
    () =>
      Effect.gen(function* () {
        const zotero = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          zotero.writeCsl(
            "journal-broken.csl",
            `<?xml version="1.0"?><style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info><id>${BROKEN_DEPENDENT}</id><link href="${PARENT}" rel="independent-parent"/></info><layout/></citation></style>`,
          ),
        );

        const csl = yield* zotero.csl(BROKEN_DEPENDENT);
        expect(csl).toMatchObject({
          errors: [
            {
              code: "style-invalid",
              styleId: BROKEN_DEPENDENT,
              parentId: PARENT,
            },
          ],
        });
      }),
  );

  effectIt.effect("reports a materialization that fails", () =>
    Effect.gen(function* () {
      const zotero = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );

      const error = yield* Effect.flip(
        resolveCslStyle(PARENT, {
          resolve: (styleId) =>
            resolveInstalledStyle(zotero.dataDir, { styleId }),
          materialize: () =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "Unknown",
                module: "FileSystem",
                method: "writeFileString",
                description: "no space left on device",
              }),
            ),
        }),
      );
      expect(error).toMatchObject({
        _tag: "CslWriteError",
        styleId: PARENT,
        cause: {
          _tag: "PlatformError",
          reason: { description: "no space left on device" },
        },
      });
    }),
  );
});

function pathOf(response: CslResponse): string {
  expect(response).not.toHaveProperty("errors");
  const path = "path" in response ? response.path : "";
  expect(isAbsolute(path)).toBe(true);
  return path;
}

interface StyleFixture {
  id: string;
  parentId?: string;
  defaultLocale?: string;
  body?: string;
  hidden?: boolean;
}

interface ZoteroStyles extends AsyncDisposable {
  dataDir: string;
  csl: (styleId: string) => ReturnType<typeof resolveCslStyle>;
  writeStyle: (filename: string, fixture: StyleFixture) => Promise<void>;
  writeCsl: (filename: string, xml: string) => Promise<void>;
}

async function installStyles(): Promise<ZoteroStyles> {
  await using stack = new AsyncDisposableStack();
  const root = stack.adopt(
    await mkdtemp(join(tmpdir(), "zotlit-csl-command-")),
    (dir) => rm(dir, { recursive: true, force: true }),
  );
  deniedReads.clear();

  const dataDir = join(root, "zotero");
  const store = join(root, "store");
  const writeCsl = async (
    filename: string,
    xml: string,
    { hidden = false } = {},
  ): Promise<void> => {
    const dir = join(dataDir, "styles", ...(hidden ? ["hidden"] : []));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, filename), xml);
  };
  await writeCsl("journal.csl", styleXml({ id: PARENT }), { hidden: true });
  await writeCsl(
    "journal-german.csl",
    styleXml({ id: DEPENDENT, parentId: PARENT, defaultLocale: "de-DE" }),
  );

  const held = stack.move();
  return {
    dataDir,
    csl: (styleId) =>
      resolveCslStyle(styleId, {
        resolve: (requested) =>
          resolveInstalledStyle(dataDir, { styleId: requested }),
        materialize: (xml) => materializeCslStyle(xml, store),
      }),
    writeStyle: (filename, fixture) =>
      writeCsl(filename, styleXml(fixture), fixture),
    writeCsl: (filename, xml) => writeCsl(filename, xml),
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}

function styleXml({ id, parentId, defaultLocale, body }: StyleFixture): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"${
      defaultLocale === undefined ? "" : ` default-locale="${defaultLocale}"`
    }>`,
    "  <info>",
    `    <id>${id}</id>`,
    ...(parentId === undefined
      ? []
      : [`    <link href="${parentId}" rel="independent-parent"/>`]),
    "  </info>",
    ...(parentId === undefined
      ? [
          body ??
            `  <bibliography><layout><text value="${id}"/></layout></bibliography>`,
        ]
      : []),
    "</style>",
  ].join("\n");
}
