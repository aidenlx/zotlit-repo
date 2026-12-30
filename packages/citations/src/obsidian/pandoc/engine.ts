import type {
  PandocConvertResult,
  PandocOptions,
  PandocRuntime,
  VirtualFiles,
} from "#core/pandoc/runtime.ts";
import type { Pandoc } from "#worker/citation-engine/ast.ts";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { getFrontMatterInfo } from "obsidian";

import type { CslItemData } from "@zotlit/db";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

import { bibliographyHeadingFilter } from "#core/pandoc/bibliography-heading.ts";
import { defaultLocaleOf } from "#core/pandoc/csl-style.ts";
import { createPandocRuntime } from "#core/pandoc/runtime.ts";

export type DocumentFormat = "docx" | "html";

export interface PrepareRequest {
  markdown: string;
  luaFilters?: readonly string[];
  files?: VirtualFiles;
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

export interface ExportEngine extends AsyncDisposable {
  prepareDocument(request: PrepareRequest): Promise<PreparedDocument>;
  renderPrepared(request: RenderRequest): Promise<Uint8Array>;
}

export class ExportEngineError extends Schema.TaggedError<
  ExportEngineError,
  { readonly brand: unique symbol }
>()("ExportEngineError", { message: Schema.String }) {}

const MARKDOWN_READER =
  "markdown+wikilinks_title_after_pipe-blank_before_blockquote-pandoc_title_block-yaml_metadata_block-simple_tables-multiline_tables";

const STYLE_FILE = "style.csl";
const BIBLIOGRAPHY_FILE = "bibliography.json";
const PROPERTIES_FILE = "document-properties.yaml";

export async function createExportEngine(
  wasmBinary: Blob | Uint8Array<ArrayBuffer>,
): Promise<ExportEngine> {
  return new PandocExportEngine(await createPandocRuntime(wasmBinary));
}

interface ConversionRequest {
  options: PandocOptions;
  stdin: string;
  files: VirtualFiles;
}

class PandocExportEngine implements ExportEngine {
  #runtime: PandocRuntime | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(runtime: PandocRuntime) {
    this.#runtime = runtime;
  }

  async prepareDocument({
    markdown,
    luaFilters = [],
    files = {},
  }: PrepareRequest): Promise<PreparedDocument> {
    const filterFiles = Object.fromEntries(
      luaFilters.map((source, index) => [`filter-${index}.lua`, source]),
    );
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
        filters: Object.keys(filterFiles),
      },
      stdin: markdown.slice(properties.contentStart),
      files: { ...files, ...filterFiles, ...metadataFiles },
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
      stdin: documentJson(document),
      files: {
        ...(locale === undefined
          ? {}
          : { [LOCALE_FILTER_FILE]: citationLocaleFilter(locale) }),
        [HEADING_FILTER_FILE]: bibliographyHeadingFilter(
          styleXml === undefined ? undefined : defaultLocaleOf(styleXml),
        ),
        [BIBLIOGRAPHY_FILE]: JSON.stringify(bibliography),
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

  async [Symbol.asyncDispose](): Promise<void> {
    this.#runtime = undefined;
    await this.#queue;
  }

  #convert({
    options,
    stdin,
    files,
  }: ConversionRequest): Promise<PandocConvertResult> {
    const result = this.#queue.then(() => {
      const runtime = this.#runtime;
      if (!runtime)
        throw ExportEngineError.make({ message: "The engine is disposed" });

      const converted = runtime.convert(options, stdin, files);
      if (converted.stderr)
        throw ExportEngineError.make({ message: converted.stderr.trim() });
      Effect.runSyncWith(logServices)(
        Effect.logDebug("Pandoc conversion finished").pipe(
          Effect.annotateLogs({
            messages: converted.messages,
          }),
          withLogCategory("pandoc"),
        ),
      );
      return converted;
    });
    this.#queue = result.catch(() => undefined);
    return result;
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

  toJson(): string {
    return JSON.stringify(this.#ast);
  }
}

function documentJson(document: PreparedDocument): string {
  if (!(document instanceof PandocPreparedDocument)) {
    throw ExportEngineError.make({
      message: "The document was prepared by no engine",
    });
  }
  return document.toJson();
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
