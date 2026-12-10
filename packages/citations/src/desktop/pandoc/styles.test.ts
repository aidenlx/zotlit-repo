import type { ResolvedCslStyle } from "#core/pandoc/csl-style.ts";

import "#__fixtures__/dom-parser.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import {
  listInstalledStyles,
  listInstalledStylesOrNone,
} from "./installed-styles.ts";
import {
  InstalledStyleCache as EffectStyleCache,
  resolveInstalledStyle as resolveStyleEffect,
} from "./styles.ts";

import { styleHasEntryMarkers } from "#core/pandoc/csl-style.ts";

let allowedReads = Number.POSITIVE_INFINITY;

const deniedReads = new Set<string>();

const deniedDirs = new Set<string>();

const refused = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
  });

const deniedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (fs) =>
    FileSystem.make({
      ...fs,
      readDirectory: (path, options) =>
        deniedDirs.has(basename(path))
          ? Effect.fail(refused("readDirectory", path))
          : fs.readDirectory(path, options),
      readFile: (path) =>
        allowedReads-- <= 0 || deniedReads.has(basename(path))
          ? Effect.fail(refused("readFile", path))
          : fs.readFile(path),
    }),
  ),
).pipe(Layer.provide(NodeFileSystem.layer));

const resolveInstalledStyle = (
  dataDir: string,
  request: Parameters<typeof resolveStyleEffect>[1],
) =>
  resolveStyleEffect(dataDir, request).pipe(Effect.provide(deniedFileSystem));
class InstalledStyleCache {
  readonly cache = new EffectStyleCache();
  resolve(dataDir: string, request: Parameters<typeof resolveStyleEffect>[1]) {
    return this.cache
      .resolve(dataDir, request)
      .pipe(Effect.provide(deniedFileSystem));
  }
}
const listed = (dataDir: string) =>
  listInstalledStyles(dataDir).pipe(Effect.provide(deniedFileSystem));

interface StyleFixture {
  id: string;
  title?: string;
  parentId?: string;
  defaultLocale?: string;
  hidden?: boolean;
}

interface StyleLibrary extends AsyncDisposable {
  dataDir: string;
  writeStyle: (filename: string, fixture: StyleFixture) => Promise<void>;
  writeCsl: (
    filename: string,
    xml: string,
    options?: { hidden?: boolean },
  ) => Promise<void>;
  pathOf: (filename: string, options?: { hidden?: boolean }) => string;
}

async function installStyles(): Promise<StyleLibrary> {
  await using stack = new AsyncDisposableStack();
  const dataDir = stack.adopt(
    await mkdtemp(join(tmpdir(), "zotlit-csl-styles-")),
    (dir) => rm(dir, { recursive: true, force: true }),
  );
  allowedReads = Number.POSITIVE_INFINITY;
  deniedReads.clear();
  deniedDirs.clear();

  const pathOf = (filename: string, { hidden = false } = {}): string =>
    join(dataDir, "styles", ...(hidden ? ["hidden"] : []), filename);
  const writeCsl = async (
    filename: string,
    xml: string,
    options: { hidden?: boolean } = {},
  ): Promise<void> => {
    const path = pathOf(filename, options);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, xml);
  };

  const held = stack.move();
  return {
    dataDir,
    pathOf,
    writeCsl,
    writeStyle: (filename, fixture) =>
      writeCsl(filename, styleXml(fixture), fixture),
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}

function styleXml({
  id,
  title,
  parentId,
  defaultLocale,
}: StyleFixture): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"${
      defaultLocale === undefined ? "" : ` default-locale="${defaultLocale}"`
    }>`,
    "  <info>",
    ...(title === undefined ? [] : [`    <title>${title}</title>`]),
    `    <id>${id}</id>`,
    `    <link href="${id}" rel="self"/>`,
    ...(parentId === undefined
      ? []
      : [`    <link href="${parentId}" rel="independent-parent"/>`]),
    "  </info>",
    `  <bibliography><layout><text value="${id}"/></layout></bibliography>`,
    "</style>",
  ].join("\n");
}

function installedXml(style: ResolvedCslStyle): string {
  expect(style.kind).toBe("installed");
  return style.kind === "installed" ? style.xml : "";
}

describe("listInstalledStyles", () => {
  effectIt.effect(
    "keeps readable picker choices when the hidden directory refuses a read",
    () =>
      Effect.gen(function* () {
        const APA = "http://www.zotero.org/styles/apa";
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, title: "APA" }),
        );
        deniedDirs.add("hidden");
        const installedStylesOrNone = yield* listInstalledStylesOrNone(
          library.dataDir,
        ).pipe(Effect.provide(deniedFileSystem));
        expect(installedStylesOrNone).toEqual([{ id: APA, title: "APA" }]);
      }),
  );

  effectIt.effect("lists visible styles by style ID, sorted by title", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", {
          id: "http://www.zotero.org/styles/apa",
          title: "APA Style 7th edition",
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("renamed.csl", {
          id: "http://www.zotero.org/styles/chicago-author-date",
          title: "Chicago Manual of Style 18th edition (author-date)",
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("notes.txt", { id: "not-a-style" }),
      );

      const listedResult = yield* listed(library.dataDir);
      expect(listedResult).toEqual([
        {
          id: "http://www.zotero.org/styles/apa",
          title: "APA Style 7th edition",
        },
        {
          id: "http://www.zotero.org/styles/chicago-author-date",
          title: "Chicago Manual of Style 18th edition (author-date)",
        },
      ]);
    }),
  );

  effectIt.effect(
    "omits hidden styles, which serve only as independent parents",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", {
            id: "http://www.zotero.org/styles/nature",
            title: "Nature",
            hidden: true,
          }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", {
            id: "http://www.zotero.org/styles/apa",
            title: "APA",
          }),
        );

        const listedResult = yield* listed(library.dataDir);
        expect(listedResult).toEqual([
          { id: "http://www.zotero.org/styles/apa", title: "APA" },
        ]);
      }),
  );

  effectIt.effect(
    "omits a dependent style whose independent parent is unavailable",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("orphan.csl", {
            id: "http://www.zotero.org/styles/orphan",
            title: "Orphan",
            parentId: "http://www.zotero.org/styles/uninstalled",
          }),
        );

        const listedResult = yield* listed(library.dataDir);
        expect(listedResult).toEqual([]);
      }),
  );

  effectIt.effect(
    "decodes entities in a title and falls back to the style ID",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("ampersand.csl", {
            id: "http://www.zotero.org/styles/ampersand",
            title: "Alcohol &amp; Drug Education",
          }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("my-private-draft.csl", {
            id: "http://www.zotero.org/styles/untitled",
          }),
        );

        const listedResult = yield* listed(library.dataDir);
        expect(listedResult).toEqual([
          {
            id: "http://www.zotero.org/styles/ampersand",
            title: "Alcohol & Drug Education",
          },
          {
            id: "http://www.zotero.org/styles/untitled",
            title: "http://www.zotero.org/styles/untitled",
          },
        ]);
      }),
  );

  effectIt.effect("lists nothing when Zotero installed no styles", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );

      const listedResult = yield* listed(library.dataDir);
      expect(listedResult).toEqual([]);
    }),
  );

  effectIt.effect("lists nothing when the styles folder is empty", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        mkdir(join(library.dataDir, "styles"), { recursive: true }),
      );

      const listedResult = yield* listed(library.dataDir);
      expect(listedResult).toEqual([]);
    }),
  );

  effectIt.effect("skips a CSL file it cannot read", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", {
          id: "http://www.zotero.org/styles/apa",
          title: "APA",
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature.csl", {
          id: "http://www.zotero.org/styles/nature",
          title: "Nature",
        }),
      );
      deniedReads.add("nature.csl");

      const listedResult = yield* listed(library.dataDir);
      expect(listedResult).toEqual([
        { id: "http://www.zotero.org/styles/apa", title: "APA" },
      ]);
    }),
  );

  effectIt.effect("fails when the styles folder cannot be read", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", {
          id: "http://www.zotero.org/styles/apa",
          title: "APA",
        }),
      );
      deniedDirs.add("styles");

      const error = yield* Effect.flip(listed(library.dataDir));
      expect(error).toMatchObject({
        _tag: "PlatformError",
        reason: { _tag: "PermissionDenied" },
      });
    }),
  );

  effectIt.effect("fails when the hidden styles folder cannot be read", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", {
          id: "http://www.zotero.org/styles/apa",
          title: "APA",
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature-neuroscience.csl", {
          id: "http://www.zotero.org/styles/nature-neuroscience",
          title: "Nature Neuroscience",
          parentId: "http://www.zotero.org/styles/nature",
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature.csl", {
          id: "http://www.zotero.org/styles/nature",
          title: "Nature",
          hidden: true,
        }),
      );
      deniedDirs.add("hidden");

      const error = yield* Effect.flip(listed(library.dataDir));
      expect(error).toMatchObject({
        _tag: "PlatformError",
        reason: { _tag: "PermissionDenied" },
      });
    }),
  );
});

describe("resolveInstalledStyle", () => {
  const APA = "http://www.zotero.org/styles/apa";
  const IEEE = "http://www.zotero.org/styles/ieee";
  const NATURE = "http://www.zotero.org/styles/nature";
  const NATURE_NEUROSCIENCE =
    "http://www.zotero.org/styles/nature-neuroscience";

  effectIt.effect("resolves an independent style to its own content", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", { id: APA, title: "APA" }),
      );

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toMatchObject({
        kind: "installed",
        styleId: APA,
        parentId: undefined,
        xml: stringContaining(`<id>${APA}</id>`),
      });
    }),
  );

  effectIt.effect(
    "keeps a dependent style's identity, provenance, and default locale",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature-neuroscience.csl", {
            id: NATURE_NEUROSCIENCE,
            title: "Nature Neuroscience",
            parentId: NATURE,
            defaultLocale: "de-DE",
          }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", {
            id: NATURE,
            title: "Nature",
            hidden: true,
          }),
        );

        const style = yield* resolveInstalledStyle(library.dataDir, {
          styleId: NATURE_NEUROSCIENCE,
        });

        expect(style).toMatchObject({
          kind: "installed",
          styleId: NATURE_NEUROSCIENCE,
          parentId: NATURE,
        });
        expect(installedXml(style)).toContain(`<id>${NATURE}</id>`);
        expect(installedXml(style)).toContain('default-locale="de-DE"');
      }),
  );

  effectIt.effect(
    "leaves a dependent style that declares no locale to its parent's",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature-neuroscience.csl", {
            id: NATURE_NEUROSCIENCE,
            title: "Nature Neuroscience",
            parentId: NATURE,
          }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", {
            id: NATURE,
            title: "Nature",
            defaultLocale: "en-GB",
            hidden: true,
          }),
        );

        const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
          styleId: NATURE_NEUROSCIENCE,
        });
        expect(installedStyle).toMatchObject({
          kind: "installed",
          xml: stringContaining('default-locale="en-GB"'),
        });
      }),
  );

  effectIt.effect(
    "reads a dependent style whichever way its XML writes attributes",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeCsl(
            "nature-neuroscience.csl",
            [
              '<?xml version="1.0" encoding="utf-8"?>',
              "<style xmlns='http://purl.org/net/xbiblio/csl' version='1.0' default-locale = 'de-DE'>",
              "  <info>",
              "    <title>Nature Neuroscience</title>",
              `    <id>${NATURE_NEUROSCIENCE}</id>`,
              `    <link href = '${NATURE_NEUROSCIENCE}' rel = 'self'/>`,
              `    <link href = '${NATURE}' rel = 'independent-parent'/>`,
              "  </info>",
              "</style>",
            ].join("\n"),
          ),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", {
            id: NATURE,
            title: "Nature",
            hidden: true,
          }),
        );

        const style = yield* resolveInstalledStyle(library.dataDir, {
          styleId: NATURE_NEUROSCIENCE,
        });

        expect(style).toMatchObject({
          kind: "installed",
          styleId: NATURE_NEUROSCIENCE,
          parentId: NATURE,
        });
        expect(installedXml(style)).toContain(`<id>${NATURE}</id>`);
        expect(installedXml(style)).toContain('default-locale="de-DE"');
      }),
  );

  effectIt.effect(
    "reads a dependent style written under a namespace prefix",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeCsl(
            "nature-neuroscience.csl",
            [
              '<?xml version="1.0" encoding="utf-8"?>',
              '<cs:style xmlns:cs="http://purl.org/net/xbiblio/csl" version="1.0" default-locale="de-DE">',
              "  <cs:info>",
              "    <cs:title>Nature Neuroscience</cs:title>",
              `    <cs:id>${NATURE_NEUROSCIENCE}</cs:id>`,
              `    <cs:link href="${NATURE_NEUROSCIENCE}" rel="self"/>`,
              `    <cs:link href="${NATURE}" rel="independent-parent"/>`,
              "  </cs:info>",
              "</cs:style>",
            ].join("\n"),
          ),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", {
            id: NATURE,
            title: "Nature",
            hidden: true,
          }),
        );

        const listedResult = yield* listed(library.dataDir);
        expect(listedResult).toEqual([
          { id: NATURE_NEUROSCIENCE, title: "Nature Neuroscience" },
        ]);
        const style = yield* resolveInstalledStyle(library.dataDir, {
          styleId: NATURE_NEUROSCIENCE,
        });

        expect(style).toMatchObject({
          kind: "installed",
          styleId: NATURE_NEUROSCIENCE,
          parentId: NATURE,
        });
        expect(installedXml(style)).toContain(`<id>${NATURE}</id>`);
        expect(installedXml(style)).toContain('default-locale="de-DE"');
      }),
  );

  effectIt.effect(
    "renders a Citation Locale into a style written under a namespace prefix",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeCsl(
            "apa.csl",
            [
              '<?xml version="1.0" encoding="utf-8"?>',
              '<cs:style xmlns:cs="http://purl.org/net/xbiblio/csl" version="1.0" default-locale="en-US">',
              `  <cs:info><cs:title>APA</cs:title><cs:id>${APA}</cs:id></cs:info>`,
              '  <cs:bibliography><cs:layout><cs:text value="apa"/></cs:layout></cs:bibliography>',
              "</cs:style>",
            ].join("\n"),
          ),
        );

        const style = yield* resolveInstalledStyle(library.dataDir, {
          styleId: APA,
          locale: "zh-CN",
        });

        expect(installedXml(style)).toContain("<cs:style xmlns:cs=");
        expect(installedXml(style)).toContain('default-locale="zh-CN"');
        expect(installedXml(style)).not.toContain('default-locale="en-US"');
      }),
  );

  effectIt.effect(
    "names a style by the identity its encoded ID stands for",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        const ID = "http://example.com/styles?a=1&b=2";
        yield* Effect.promise(() =>
          library.writeCsl(
            "encoded.csl",
            [
              '<?xml version="1.0" encoding="utf-8"?>',
              '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">',
              "  <info>",
              "    <title>Encoded</title>",
              "    <id>http://example.com/styles?a=1&amp;b=2</id>",
              "  </info>",
              '  <bibliography><layout><text value="encoded"/></layout></bibliography>',
              "</style>",
            ].join("\n"),
          ),
        );

        const listedResult = yield* listed(library.dataDir);
        expect(listedResult).toEqual([{ id: ID, title: "Encoded" }]);
        const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
          styleId: ID,
        });
        expect(installedStyle).toMatchObject({
          kind: "installed",
          styleId: ID,
        });
      }),
  );

  effectIt.effect(
    "renders an explicit Citation Locale over every style's own",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature-neuroscience.csl", {
            id: NATURE_NEUROSCIENCE,
            parentId: NATURE,
            defaultLocale: "de-DE",
          }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", { id: NATURE, hidden: true }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, defaultLocale: "en-US" }),
        );

        const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
          styleId: NATURE_NEUROSCIENCE,
          locale: "fr-FR",
        });
        const dependent = installedXml(installedStyle);
        expect(dependent).toContain('default-locale="fr-FR"');
        expect(dependent).not.toContain("de-DE");

        const apaStyle = yield* resolveInstalledStyle(library.dataDir, {
          styleId: APA,
          locale: "fr-FR",
        });
        const independent = installedXml(apaStyle);
        expect(independent).toContain('default-locale="fr-FR"');
        expect(independent).not.toContain("en-US");
      }),
  );

  effectIt.effect("keeps Default and every unusable selection distinct", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("orphan.csl", {
          id: "http://www.zotero.org/styles/orphan",
          title: "Orphan",
          parentId: "http://www.zotero.org/styles/uninstalled",
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("grandchild.csl", {
          id: "http://www.zotero.org/styles/grandchild",
          parentId: "http://www.zotero.org/styles/orphan",
        }),
      );

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: null,
      });
      expect(installedStyle).toEqual({ kind: "default" });
      const localizedDefault = yield* resolveInstalledStyle(library.dataDir, {
        styleId: null,
        locale: "de-DE",
      });
      expect(localizedDefault).toEqual({ kind: "default", locale: "de-DE" });
      const removedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: "http://www.zotero.org/styles/removed",
      });
      expect(removedStyle).toEqual({
        kind: "failed",
        styleId: "http://www.zotero.org/styles/removed",
        reason: "style-missing",
      });
      const orphanStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: "http://www.zotero.org/styles/orphan",
      });
      expect(orphanStyle).toEqual({
        kind: "failed",
        styleId: "http://www.zotero.org/styles/orphan",
        parentId: "http://www.zotero.org/styles/uninstalled",
        reason: "parent-missing",
      });
      const grandchildStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: "http://www.zotero.org/styles/grandchild",
      });
      expect(grandchildStyle).toEqual({
        kind: "failed",
        styleId: "http://www.zotero.org/styles/grandchild",
        parentId: "http://www.zotero.org/styles/orphan",
        reason: "invalid",
      });
    }),
  );

  effectIt.effect("reports a style whose file stops being readable", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", { id: APA, title: "APA" }),
      );
      allowedReads = 1;

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: APA,
        reason: "unreadable",
      });
    }),
  );

  effectIt.effect("reports a style whose file stays out of reach", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", { id: APA, title: "APA" }),
      );
      deniedReads.add("apa.csl");

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: APA,
        reason: "unreadable",
      });
    }),
  );

  effectIt.effect("reports an independent parent that stays out of reach", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature-neuroscience.csl", {
          id: NATURE_NEUROSCIENCE,
          parentId: NATURE,
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature.csl", { id: NATURE, hidden: true }),
      );
      deniedReads.add("nature.csl");

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: NATURE_NEUROSCIENCE,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: NATURE_NEUROSCIENCE,
        parentId: NATURE,
        reason: "unreadable",
      });
    }),
  );

  effectIt.effect("reports a styles directory that refuses to be listed", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("apa.csl", { id: APA, title: "APA" }),
      );
      deniedDirs.add("styles");

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: APA,
        reason: "unreadable",
      });
    }),
  );

  effectIt.effect("reports a hidden directory that refuses to be listed", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature-neuroscience.csl", {
          id: NATURE_NEUROSCIENCE,
          parentId: NATURE,
        }),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature.csl", { id: NATURE, hidden: true }),
      );
      deniedDirs.add("hidden");

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: NATURE_NEUROSCIENCE,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: NATURE_NEUROSCIENCE,
        parentId: NATURE,
        reason: "unreadable",
      });
    }),
  );

  effectIt.effect("reports content that is no CSL style", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeCsl("apa.csl", `<info><id>${APA}</id></info>`),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "dependent.csl",
          `<info><id>${NATURE_NEUROSCIENCE}</id><link href="${NATURE}" rel="independent-parent"/></info>`,
        ),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature.csl", { id: NATURE, hidden: true }),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "ieee.csl",
          `<style version="1.0"><info><id>${IEEE}</id></info></style>`,
        ),
      );

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: APA,
        reason: "invalid",
      });
      const neuroscienceStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: NATURE_NEUROSCIENCE,
      });
      expect(neuroscienceStyle).toEqual({
        kind: "failed",
        styleId: NATURE_NEUROSCIENCE,
        parentId: NATURE,
        reason: "invalid",
      });
      const ieeeStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: IEEE,
      });
      expect(ieeeStyle).toEqual({
        kind: "failed",
        styleId: IEEE,
        reason: "invalid",
      });
    }),
  );

  effectIt.effect("reports a rendering element that formats nothing", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "apa.csl",
          `<style version="1.0"><info><id>${APA}</id></info><bibliography/></style>`,
        ),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "nature.csl",
          `<style version="1.0"><info><id>${NATURE}</id></info><citation><sort><key variable="author"/></sort></citation></style>`,
        ),
      );

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: APA,
        reason: "invalid",
      });
      const natureStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: NATURE,
      });
      expect(natureStyle).toEqual({
        kind: "failed",
        styleId: NATURE,
        reason: "invalid",
      });
    }),
  );

  effectIt.effect("reports CSL a processor cannot read", () =>
    Effect.gen(function* () {
      const library = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyles()),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "apa.csl",
          `<style version="1.0"><info><id>${APA}</id></info><citation><layout/></style>`,
        ),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "ieee.csl",
          `<style version="1.0"><info><id>${IEEE}</id></info><bibliography><layout/></citation></style>`,
        ),
      );
      yield* Effect.promise(() =>
        library.writeCsl(
          "nature-neuroscience.csl",
          `<style version="1.0"><info><id>${NATURE_NEUROSCIENCE}</id><link href="${NATURE}" rel="independent-parent"/></info><layout/></citation></style>`,
        ),
      );
      yield* Effect.promise(() =>
        library.writeStyle("nature.csl", { id: NATURE, hidden: true }),
      );

      const installedStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: APA,
      });
      expect(installedStyle).toEqual({
        kind: "failed",
        styleId: APA,
        reason: "invalid",
      });
      const ieeeStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: IEEE,
      });
      expect(ieeeStyle).toEqual({
        kind: "failed",
        styleId: IEEE,
        reason: "invalid",
      });
      const neuroscienceStyle = yield* resolveInstalledStyle(library.dataDir, {
        styleId: NATURE_NEUROSCIENCE,
      });
      expect(neuroscienceStyle).toEqual({
        kind: "failed",
        styleId: NATURE_NEUROSCIENCE,
        parentId: NATURE,
        reason: "invalid",
      });
    }),
  );
});

describe("styleHasEntryMarkers", () => {
  it("finds a bibliography that separates its second field", () => {
    expect(
      styleHasEntryMarkers(`
        <style>
          <bibliography hanging-indent="true" second-field-align="flush">
            <layout />
          </bibliography>
        </style>
      `),
    ).toBe(true);
  });

  it("finds no Entry Markers in an inline bibliography or default style", () => {
    expect(
      styleHasEntryMarkers(
        "<style><bibliography><layout /></bibliography></style>",
      ),
    ).toBe(false);
    expect(styleHasEntryMarkers(undefined)).toBe(false);
  });
});

describe("InstalledStyleCache", () => {
  const APA = "http://www.zotero.org/styles/apa";
  const IEEE = "http://www.zotero.org/styles/ieee";

  const PINNED = 1_700_000_000;

  effectIt.effect(
    "answers for changed content whatever timestamp the edit left",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        const path = library.pathOf("apa.csl");
        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, title: "APA" }),
        );
        yield* Effect.promise(() => utimes(path, PINNED, PINNED));

        const styles = new InstalledStyleCache();
        const resolveResult = yield* styles.resolve(library.dataDir, {
          styleId: APA,
        });
        expect(resolveResult).toMatchObject({
          kind: "installed",
          xml: stringContaining("<title>APA</title>"),
        });

        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, title: "APA Revised" }),
        );
        yield* Effect.promise(() => utimes(path, PINNED, PINNED));
        const revised = yield* styles.resolve(library.dataDir, {
          styleId: APA,
        });
        expect(revised).toMatchObject({
          kind: "installed",
          xml: stringContaining("<title>APA Revised</title>"),
        });
      }),
  );

  effectIt.effect(
    "re-reads when the dependent style behind a held parent changes",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        const NATURE = "http://www.zotero.org/styles/nature";
        const DEPENDENT = "http://www.zotero.org/styles/nature-neuroscience";
        const dependentPath = library.pathOf("nature-neuroscience.csl");
        const parentPath = library.pathOf("nature.csl", { hidden: true });
        yield* Effect.promise(() =>
          library.writeStyle("nature-neuroscience.csl", {
            id: DEPENDENT,
            parentId: NATURE,
            defaultLocale: "de-DE",
          }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("nature.csl", { id: NATURE, hidden: true }),
        );
        yield* Effect.promise(() => utimes(dependentPath, PINNED, PINNED));
        yield* Effect.promise(() => utimes(parentPath, PINNED, PINNED));

        const styles = new InstalledStyleCache();
        const resolveResult = yield* styles.resolve(library.dataDir, {
          styleId: DEPENDENT,
        });
        expect(resolveResult).toMatchObject({
          kind: "installed",
          xml: stringContaining('default-locale="de-DE"'),
        });

        yield* Effect.promise(() =>
          library.writeStyle("nature-neuroscience.csl", {
            id: DEPENDENT,
            parentId: NATURE,
            defaultLocale: "fr-FR",
          }),
        );
        yield* Effect.promise(() =>
          utimes(dependentPath, PINNED + 1, PINNED + 1),
        );
        const rewritten = yield* styles.resolve(library.dataDir, {
          styleId: DEPENDENT,
        });
        expect(rewritten).toMatchObject({
          kind: "installed",
          xml: stringContaining('default-locale="fr-FR"'),
        });
      }),
  );

  effectIt.effect(
    "applies a Citation Locale to the style it already holds",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, title: "APA" }),
        );
        const styles = new InstalledStyleCache();

        yield* styles.resolve(library.dataDir, { styleId: APA });
        const resolveResult = yield* styles.resolve(library.dataDir, {
          styleId: APA,
          locale: "zh-CN",
        });
        expect(resolveResult).toMatchObject({
          kind: "installed",
          xml: stringContaining('default-locale="zh-CN"'),
        });
      }),
  );

  effectIt.effect(
    "reads the style the setting names, and re-reads on a change of style",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, title: "APA" }),
        );
        yield* Effect.promise(() =>
          library.writeStyle("ieee.csl", { id: IEEE, title: "IEEE" }),
        );
        const styles = new InstalledStyleCache();

        const resolveResult = yield* styles.resolve(library.dataDir, {
          styleId: APA,
        });
        expect(resolveResult).toMatchObject({
          kind: "installed",
          xml: stringContaining(`<id>${APA}</id>`),
        });
        const ieeeStyle = yield* styles.resolve(library.dataDir, {
          styleId: IEEE,
        });
        expect(ieeeStyle).toMatchObject({
          kind: "installed",
          xml: stringContaining(`<id>${IEEE}</id>`),
        });
        const apaAgain = yield* styles.resolve(library.dataDir, {
          styleId: APA,
        });
        expect(apaAgain).toMatchObject({
          kind: "installed",
          xml: stringContaining(`<id>${APA}</id>`),
        });
      }),
  );

  effectIt.effect(
    "keeps Default and an unavailable style distinct without holding either",
    () =>
      Effect.gen(function* () {
        const library = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyles()),
        );
        const styles = new InstalledStyleCache();

        const resolveResult = yield* styles.resolve(library.dataDir, {
          styleId: null,
        });
        expect(resolveResult).toEqual({ kind: "default" });
        const missingApa = yield* styles.resolve(library.dataDir, {
          styleId: APA,
        });
        expect(missingApa).toEqual({
          kind: "failed",
          styleId: APA,
          reason: "style-missing",
        });

        yield* Effect.promise(() =>
          library.writeStyle("apa.csl", { id: APA, title: "APA" }),
        );
        const installedApa = yield* styles.resolve(library.dataDir, {
          styleId: APA,
        });
        expect(installedApa).toMatchObject({
          kind: "installed",
          xml: stringContaining(`<id>${APA}</id>`),
        });
      }),
  );
});
