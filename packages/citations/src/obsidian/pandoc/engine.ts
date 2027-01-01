import type { PandocWorker } from "#core/pandoc/worker-host.ts";
import type { Pandoc } from "#worker/citation-engine/ast.ts";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { getFrontMatterInfo } from "obsidian";

import type { CslItemData } from "@zotlit/db";
import {
  CITE_FILTER_FILE,
  RESOLVE_MAP_FILE,
} from "@zotlit/pandoc-pack/worker/protocol.ts";
import type {
  Conversion,
  ConversionResult,
  PandocOptions,
  VirtualFiles,
} from "@zotlit/pandoc-pack/worker/protocol.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

import { bibliographyHeadingFilter } from "#core/pandoc/bibliography-heading.ts";
import { citeprocItemsJson } from "#core/pandoc/citeproc-date.ts";
import { defaultLocaleOf } from "#core/pandoc/csl-style.ts";
import { citationJson } from "#core/pandoc/locator.ts";

export type DocumentFormat = "docx" | "html";

export interface ResolveMap {
  citations: Readonly<Record<string, string>>;
  selectedLiterals?: Readonly<Record<string, string>>;
  literalMarker?: string;
}

export interface PrepareRequest {
  markdown: string;
  resolveMap: ResolveMap;
}

export interface PreparedDocument {
  readonly citedIds: readonly string[];
  withCitedIds(canonical: ReadonlyMap<string, string>): PreparedDocument;
}

export interface RenderRequest {
  document: PreparedDocument;
  format: DocumentFormat;
  bibliography: readonly CslItemData[];
  styleXml?: string;
  locale?: string;
}

export interface ExportEngine extends Disposable {
  prepareDocument(request: PrepareRequest): Promise<PreparedDocument>;
  renderPrepared(request: RenderRequest): Promise<Uint8Array>;
}

export class ExportEngineError extends Schema.TaggedError<
  ExportEngineError,
  { readonly brand: unique symbol }
>()("ExportEngineError", { message: Schema.String }) {}

import { MARKDOWN_READER } from "#worker/reader.ts";

const STYLE_FILE = "style.csl";
const BIBLIOGRAPHY_FILE = "bibliography.json";
const PROPERTIES_FILE = "document-properties.yaml";

export class PandocExportEngine implements ExportEngine {
  readonly #pandoc: PandocWorker;

  constructor(pandoc: PandocWorker) {
    this.#pandoc = pandoc;
  }

  async prepareDocument({
    markdown,
    resolveMap,
  }: PrepareRequest): Promise<PreparedDocument> {
    const properties = getFrontMatterInfo(markdown);
    const metadataFiles: Record<string, string> = properties.exists
      ? { [PROPERTIES_FILE]: properties.frontmatter }
      : {};
    const { stdout } = await this.#convert({
      options: {
        from: MARKDOWN_READER,
        "metadata-files": Object.keys(metadataFiles),
        to: "json",
        standalone: false,
        filters: [CITE_FILTER_FILE],
      },
      stdin: markdown.slice(properties.contentStart),
      files: {
        [RESOLVE_MAP_FILE]: JSON.stringify(resolveMap),
        ...metadataFiles,
      },
    });
    return new PandocPreparedDocument(JSON.parse(stdout) as Pandoc);
  }

  async renderPrepared({
    document,
    format,
    bibliography,
    styleXml,
    locale,
  }: RenderRequest): Promise<Uint8Array> {
    const outputName = `output.${format}`;
    const style = styleInput(styleXml);
    const localePass = locale === undefined ? [] : [LOCALE_FILTER_FILE];
    const { outputFile } = await this.#convert({
      options: {
        from: "json",
        to: format,
        standalone: true,
        filters: [
          ...localePass,
          HEADING_FILTER_FILE,
          "citeproc",
          ...localePass,
        ],
        bibliography: [BIBLIOGRAPHY_FILE],
        "output-file": outputName,
        ...style.options,
      },
      stdin: documentJson(document, styleXml, locale),
      files: {
        ...(locale === undefined
          ? {}
          : { [LOCALE_FILTER_FILE]: citationLocaleFilter(locale) }),
        [HEADING_FILTER_FILE]: bibliographyHeadingFilter(
          styleXml === undefined ? undefined : defaultLocaleOf(styleXml),
        ),
        [BIBLIOGRAPHY_FILE]: citeprocItemsJson(bibliography),
        ...style.files,
      },
    });
    if (!outputFile) {
      throw ExportEngineError.make({
        message: `Pandoc wrote no ${format} output`,
      });
    }
    return outputFile;
  }

  [Symbol.dispose](): void {
    this.#pandoc[Symbol.dispose]();
  }

  async #convert(conversion: Conversion): Promise<ConversionResult> {
    const converted = await this.#pandoc.convert(conversion);
    if (converted.stderr)
      throw ExportEngineError.make({ message: converted.stderr.trim() });
    Effect.runSyncWith(logServices)(
      Effect.logDebug("Pandoc conversion finished").pipe(
        Effect.annotateLogs({ messages: converted.warningsJson }),
        withLogCategory("pandoc"),
      ),
    );
    return converted;
  }
}

class PandocPreparedDocument implements PreparedDocument {
  readonly #ast: Pandoc;
  #citedIds: readonly string[] | undefined;

  constructor(ast: Pandoc) {
    this.#ast = ast;
  }

  get citedIds(): readonly string[] {
    this.#citedIds ??= distinct([
      ...collectCitedIds(this.#ast.blocks, []),
      ...collectCitedIds(this.#ast.meta, []),
    ]);
    return this.#citedIds;
  }

  withCitedIds(canonical: ReadonlyMap<string, string>): PreparedDocument {
    return new PandocPreparedDocument(
      rewriteCitedIds(this.#ast, canonical) as Pandoc,
    );
  }

  toJson(styleXml?: string, locale?: string): string {
    return citationJson(this.#ast, styleXml, locale);
  }
}

function documentJson(
  document: PreparedDocument,
  styleXml?: string,
  locale?: string,
): string {
  if (!(document instanceof PandocPreparedDocument)) {
    throw ExportEngineError.make({
      message: "The document was prepared by no engine",
    });
  }
  return document.toJson(styleXml, locale);
}

const NOCITE_WILDCARD = "*";

function collectCitedIds(value: unknown, into: string[]): string[] {
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) collectCitedIds(item, into);
    return into;
  }
  if (typeof value !== "object" || value === null) return into;
  for (const [key, nested] of Object.entries(value)) {
    if (key !== "citationId" || typeof nested !== "string") {
      collectCitedIds(nested, into);
    } else if (nested !== NOCITE_WILDCARD) {
      into.push(nested);
    }
  }
  return into;
}

function rewriteCitedIds(
  value: unknown,
  canonical: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => rewriteCitedIds(item, canonical));
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      key === "citationId" && typeof nested === "string"
        ? (canonical.get(nested) ?? nested)
        : rewriteCitedIds(nested, canonical),
    ]),
  );
}

function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

const LOCALE_FILTER_FILE = "citation-locale.lua";
const HEADING_FILTER_FILE = "bibliography-heading.lua";

function citationLocaleFilter(locale: string): string {
  const marker = `zotlit-citation-locale-${SecureRandom.uuidV4Unsafe()}`;
  return `local MARKER = ${JSON.stringify(marker)}

function Meta(meta)
  if meta[MARKER] then
    meta.lang = nil
    meta[MARKER] = nil
  elseif not meta.lang then
    meta.lang = pandoc.MetaString(${JSON.stringify(locale)})
    meta[MARKER] = true
  end
  return meta
end
`;
}

function styleInput(styleXml: string | undefined): {
  options: PandocOptions;
  files: VirtualFiles;
} {
  return styleXml === undefined
    ? { options: {}, files: {} }
    : { options: { csl: STYLE_FILE }, files: { [STYLE_FILE]: styleXml } };
}
