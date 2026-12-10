import { Array as Arr } from "effect";

import type {
  RenderCaller,
  RenderDiagnostic,
  RenderEngineLocation,
  RenderIdentity,
} from "./render-diagnostic.ts";

export const REPORT_UNAVAILABLE = "unavailable";

/** The copied report is at most this many characters long. */
export const REPORT_MAX_LENGTH = 12_000;

const TEMPLATE_DATA = "[template data]";
const WITHHELD =
  "[left out: this text can contain your Zotero data. Read it in full in the Problems area of the Template Workbench]";
const CUT = "\n[cut to the report limit]";
const SHORTEST_MASKED = 4;
const QUOTES = ['"', "'", "`"];

/**
 * The template data that one attempt read, kept to mask it out of engine text
 * before that text goes into the copied report. It stays local: it serializes
 * to nothing.
 */
export class AttemptData {
  /** An attempt that read no template data, such as a document parse. */
  static readonly none = new AttemptData([], "");
  /** A failure caught where its template data is out of reach: its engine text stays out of the report. */
  static readonly unknown = new AttemptData(null, "");

  static of(read: {
    readonly roots: readonly unknown[];
    readonly source: string;
  }): AttemptData {
    return new AttemptData(read.roots, read.source);
  }

  readonly #roots: readonly unknown[] | null;
  readonly #source: string;
  #values: readonly string[] | undefined;

  private constructor(roots: readonly unknown[] | null, source: string) {
    this.#roots = roots;
    this.#source = source;
  }

  toJSON(): undefined {
    return undefined;
  }

  mask(text: string): string {
    if (this.#roots === null) return WITHHELD;
    const values = (this.#values ??= dataValues(this.#roots, this.#source));
    if (values.length === 0) return text;
    const hidden = new Uint8Array(text.length);
    for (const value of values) {
      const word = PLAIN_WORD.test(value);
      for (
        let at = text.indexOf(value);
        at >= 0;
        at = text.indexOf(value, at + 1)
      )
        if (!word || standsAlone(text, at, at + value.length))
          hidden.fill(1, at, at + value.length);
    }
    for (const { from, to } of quotedRuns(text)) {
      const fragment = text.slice(from, to);
      if (
        !this.#source.includes(fragment) &&
        values.some((value) =>
          PLAIN_WORD.test(fragment)
            ? value === fragment
            : value.includes(fragment),
        )
      )
        hidden.fill(1, from, to);
    }
    let masked = "";
    for (let at = 0; at < text.length; at++) {
      if (hidden[at] === 0) masked += text[at];
      else if (at === 0 || hidden[at - 1] === 0) masked += TEMPLATE_DATA;
    }
    return masked;
  }
}

/**
 * A value of one plain word can be a word the engine writes too ("read", "line",
 * "Template"), so it is masked only where it stands alone: a whole line, a whole
 * message after the error name, or a whole quoted run. Elsewhere it stays.
 */
const PLAIN_WORD = /^\p{L}+$/u;
const ERROR_NAME = /^[\w$]*: $/u;

function standsAlone(text: string, from: number, to: number): boolean {
  const quote = text[from - 1];
  if (quote !== undefined && QUOTES.includes(quote) && text[to] === quote)
    return true;
  const lineEnd = text.indexOf("\n", to);
  const after = lineEnd < 0 ? text.slice(to) : text.slice(to, lineEnd);
  const before = text.slice(text.lastIndexOf("\n", from - 1) + 1, from);
  return after === "" && (before === "" || ERROR_NAME.test(before));
}

function dataValues(roots: readonly unknown[], source: string): string[] {
  const found = new Set<string>();
  const seen = new Set<object>();
  const pending: unknown[] = [...roots];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      if (value.length >= SHORTEST_MASKED && !source.includes(value))
        found.add(value);
      continue;
    }
    if (value === null || typeof value !== "object" || seen.has(value))
      continue;
    seen.add(value);
    if (Arr.isArray(value)) {
      pending.push(...value);
      continue;
    }
    // A helper descriptor describes the template API, not the Item.
    if ("$helper" in value) continue;
    for (const key of Object.keys(value)) {
      // Read stored values only: a getter can load lazy data.
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (property !== undefined && "value" in property)
        pending.push(property.value);
    }
  }
  return [...found].toSorted((a, b) => b.length - a.length);
}

/**
 * Engines quote a cut piece of a value, as V8's JSON.parse quotes the first
 * characters of its input, so a quoted run inside a value is template data too.
 */
function quotedRuns(text: string): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  let open: { quote: string; at: number } | null = null;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (char === "\n") open = null;
    else if (open === null) {
      if (QUOTES.includes(char)) open = { quote: char, at };
    } else if (char === open.quote) {
      if (at - open.at - 1 >= SHORTEST_MASKED)
        runs.push({ from: open.at + 1, to: at });
      open = null;
    }
  }
  return runs;
}

declare const reportTextBrand: unique symbol;

/**
 * Text that the copied report may hold. Only the mints below make it, and each
 * names where its text comes from.
 */
export type ReportText = string & { readonly [reportTextBrand]: true };

/** Text that the host computes without template data: a code, a revision, a key, a version, a time. */
function fromHost(value: string | number | undefined): ReportText | undefined {
  return value === undefined ? undefined : (String(value) as ReportText);
}

/** Text that came out of the template engine: the template data the attempt read is masked. */
function fromEngine(
  text: string | undefined,
  read: AttemptData,
): ReportText | undefined {
  return text === undefined ? undefined : (read.mask(text) as ReportText);
}

/** A vault path: the report keeps the file name, and the folders stay local. */
function fromVaultPath(path: string | undefined): ReportText | undefined {
  return path === undefined
    ? undefined
    : (path.slice(path.lastIndexOf("/") + 1) as ReportText);
}

/**
 * A source excerpt quotes the template, the researcher's own text: it keeps
 * its lines when the attempt's template data is out of reach.
 */
function fromTemplateSource(
  text: string | undefined,
  read: AttemptData,
): ReportText | undefined {
  return fromEngine(
    text,
    read === AttemptData.unknown ? AttemptData.none : read,
  );
}

const FRAME_FOLDERS =
  /([(\s])(?:[a-z]+:\/\/\/?)?(?:[a-z]:)?[\\/][^\s():]*[\\/]/giu;

/**
 * Engine stack frames name code, and keep only the file name of each path;
 * the other lines of a stack repeat the message.
 */
function fromEngineStack(
  stack: string | undefined,
  read: AttemptData,
): ReportText | undefined {
  if (stack === undefined) return undefined;
  const lines: string[] = [];
  let message: string[] = [];
  const flush = () => {
    if (message.length > 0) lines.push(read.mask(message.join("\n")));
    message = [];
  };
  for (const line of stack.split("\n")) {
    if (/^\s+at\s/u.test(line)) {
      flush();
      lines.push(line.replaceAll(FRAME_FOLDERS, "$1"));
    } else message.push(line);
  }
  flush();
  return lines.join("\n") as ReportText;
}

export interface EngineEvidence {
  readonly message: string;
  readonly name?: string;
  readonly stack?: string;
  readonly causes?: readonly string[];
  readonly context?: string;
  readonly reportedLocation?: string;
  readonly read: AttemptData;
}

export interface WorkbenchReportContext {
  readonly document?: string;
  readonly language?: string;
  readonly root?: string;
  readonly selection?: string;
  readonly zotlitVersion?: string;
  readonly hostVersion?: string;
  readonly engineVersion?: string;
}

export interface RenderReport {
  readonly code: string;
  readonly evidence?: EngineEvidence;
  readonly engineLocation?: string;
  readonly caller?: string;
  readonly repairTarget?: string;
  readonly section?: string;
  readonly capturedAt: string;
  readonly trigger: "explicit" | "automatic";
  readonly sequence?: number;
  readonly identity: RenderIdentity;
  readonly context: WorkbenchReportContext;
}

export function errorChain(error: unknown): readonly Error[] {
  const found: Error[] = [];
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();

  while (pending.length > 0) {
    const link = pending.shift();
    if (link === null || typeof link !== "object" || seen.has(link)) continue;
    seen.add(link);
    if (Error.isError(link)) found.push(link);
    const {
      cause,
      originalError,
      errors: batch,
    } = link as Record<string, unknown>;
    pending.push(cause, originalError, ...(Arr.isArray(batch) ? batch : []));
  }
  return found;
}

function readString(source: object, key: string): string | undefined {
  const value: unknown = (source as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readNumber(source: object, key: string): number | undefined {
  const value: unknown = (source as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function engineContext(error: Error): string | undefined {
  return readString(error, "context");
}

function engineReportedLocation(error: Error): string | undefined {
  const token: unknown = (error as { token?: unknown }).token;
  const where =
    readString(error, "templateName") ??
    readString(error, "filepath") ??
    readString(error, "path") ??
    (token !== null && typeof token === "object"
      ? readString(token, "file")
      : undefined);
  const line =
    readNumber(error, "line") ??
    readNumber(error, "lineNo") ??
    readNumber(error, "lineNumber");
  if (where === undefined)
    return line === undefined ? undefined : `line ${line}`;
  return line === undefined ? where : `${where}:${line}`;
}

/**
 * The engine's own account of a failure, taken where the failure is caught. The
 * caller names the template data the attempt read, so that the report can mask it.
 */
export function engineEvidence(
  error: unknown,
  read: AttemptData,
): EngineEvidence {
  const chain = errorChain(error);
  const head = chain[0];
  if (head === undefined) return { message: String(error), read };
  const causes = chain
    .slice(1)
    .map(({ message }) => message)
    .filter((message) => message.length > 0);
  const context = chain.map(engineContext).find((found) => found !== undefined);
  const reportedLocation = chain
    .map(engineReportedLocation)
    .find((found) => found !== undefined);
  return {
    message: head.message,
    ...(head.name ? { name: head.name } : {}),
    ...(head.stack === undefined ? {} : { stack: head.stack }),
    ...(causes.length > 0 ? { causes } : {}),
    ...(context === undefined ? {} : { context }),
    ...(reportedLocation === undefined ? {} : { reportedLocation }),
    read,
  };
}

function reportSection(diagnostic: RenderDiagnostic): string | undefined {
  return diagnostic.position === undefined
    ? diagnostic.part
    : `property ${diagnostic.position}`;
}

function reportEngineLocation(
  engine: RenderEngineLocation | undefined,
): string | undefined {
  if (engine === undefined) return undefined;
  const { template, line, column } = engine;
  if (line === undefined) return template;
  return column === undefined
    ? `${template}:${line}`
    : `${template}:${line}:${column}`;
}

function reportCaller(caller: RenderCaller | undefined): string | undefined {
  return caller === undefined
    ? undefined
    : (caller.document ?? caller.template);
}

function reportRepairTarget(
  callSite: RenderDiagnostic["callSite"],
): string | undefined {
  return callSite === undefined
    ? undefined
    : `offset ${callSite.from}-${callSite.to}`;
}

function reportIdentity(identity: RenderIdentity): RenderIdentity {
  const {
    previewMode,
    sourceRevision,
    snapshotRevision,
    annotationId,
    annotationRevision,
    citationVariant,
    citationExample,
    partialContext,
    partialProfile,
  } = identity;
  return {
    ...(previewMode === undefined ? {} : { previewMode }),
    sourceRevision,
    snapshotRevision,
    ...(annotationId === undefined ? {} : { annotationId }),
    ...(annotationRevision === undefined ? {} : { annotationRevision }),
    ...(citationVariant === undefined ? {} : { citationVariant }),
    ...(citationExample === undefined ? {} : { citationExample }),
    ...(partialContext === undefined ? {} : { partialContext }),
    ...(partialProfile === undefined ? {} : { partialProfile }),
  };
}

export function captureRenderReport({
  diagnostic,
  identity,
  trigger,
  sequence,
  capturedAt,
  context,
}: {
  readonly diagnostic: RenderDiagnostic;
  readonly identity: RenderIdentity;
  readonly trigger: "explicit" | "automatic";
  readonly sequence: number;
  readonly capturedAt: string;
  readonly context: WorkbenchReportContext;
}): RenderReport {
  const section = reportSection(diagnostic);
  const engineLocation = reportEngineLocation(diagnostic.engine);
  const caller = reportCaller(diagnostic.caller);
  const repairTarget = reportRepairTarget(
    diagnostic.sourceSite ?? diagnostic.callSite,
  );
  return {
    code: diagnostic.code,
    ...(diagnostic.evidence === undefined
      ? {}
      : { evidence: diagnostic.evidence }),
    ...(engineLocation === undefined ? {} : { engineLocation }),
    ...(caller === undefined ? {} : { caller }),
    ...(repairTarget === undefined ? {} : { repairTarget }),
    ...(section === undefined ? {} : { section }),
    capturedAt,
    trigger,
    sequence,
    identity: reportIdentity(identity),
    context,
  };
}

const LABELS = [
  "Engine message",
  "Problem code",
  "Engine name",
  "Reported location",
  "Engine location",
  "Calling template",
  "Repair target",
  "Document section",
  "Cause",
  "Source excerpt",
  "Stack",
  "Captured at",
  "Trigger",
  "Attempt",
  "Template document",
  "Template language",
  "Rendering root",
  "Render options",
  "Selection",
  "Source revision",
  "Snapshot revision",
  "ZotLit version",
  "Host version",
  "Engine version",
] as const;
type Label = (typeof LABELS)[number];

const TITLE = "ZotLit template error report" as ReportText;
const BLANK = "" as ReportText;

function field(label: Label, value: ReportText | undefined): ReportText {
  return `${label}: ${value === undefined || value.length === 0 ? REPORT_UNAVAILABLE : value}` as ReportText;
}

function block(label: Label, value: ReportText | undefined): ReportText {
  return value === undefined || value.length === 0
    ? field(label, undefined)
    : (`${label}:\n${value}` as ReportText);
}

/** Joins the lines of the copied report: each line is ReportText. */
export function joinReport(lines: readonly ReportText[]): string {
  return lines.join("\n");
}

function renderOptions(identity: RenderIdentity): ReportText | undefined {
  const options = [
    identity.previewMode === undefined ? null : `mode=${identity.previewMode}`,
    identity.citationVariant === undefined
      ? null
      : `citation variant=${identity.citationVariant}`,
    identity.citationExample === undefined
      ? null
      : `citation example=${identity.citationExample}`,
    identity.partialContext === undefined
      ? null
      : `partial context=${identity.partialContext}`,
    identity.partialProfile === undefined
      ? null
      : `partial profile=${identity.partialProfile}`,
  ].filter((option) => option !== null);
  return options.length === 0 ? undefined : fromHost(options.join(", "));
}

function reportSelection(
  identity: RenderIdentity,
  context: WorkbenchReportContext,
): ReportText | undefined {
  const parts = [
    context.selection === undefined ? null : `item=${context.selection}`,
    identity.annotationId === undefined
      ? null
      : `annotation=${identity.annotationId}@${identity.annotationRevision ?? REPORT_UNAVAILABLE}`,
  ].filter((entry) => entry !== null);
  return parts.length === 0 ? undefined : fromHost(parts.join(", "));
}

interface FreeText {
  readonly message?: ReportText | undefined;
  readonly cause?: ReportText | undefined;
  readonly excerpt?: ReportText | undefined;
  readonly stack?: ReportText | undefined;
}

/** When the report is too long, the stack is cut first and the engine message last. */
const CUT_ORDER = ["stack", "excerpt", "cause", "message"] as const;

function cut(text: ReportText, by: number): ReportText {
  return `${text.slice(0, Math.max(0, text.length - by - CUT.length))}${CUT}` as ReportText;
}

/** The copied report: every value in it is ReportText, so each one passed a mint that names its source. */
export function formatRenderReport(report: RenderReport): string {
  const { evidence, identity, context } = report;
  // Evidence that lost its read (a JSON copy) has no data to mask with: its engine text stays out.
  const read =
    evidence?.read instanceof AttemptData ? evidence.read : AttemptData.unknown;
  const compose = (free: FreeText) =>
    joinReport([
      TITLE,
      BLANK,
      block("Engine message", free.message),
      BLANK,
      field("Problem code", fromHost(report.code)),
      field("Engine name", fromEngine(evidence?.name, read)),
      field(
        "Reported location",
        fromEngine(
          evidence?.reportedLocation === undefined
            ? undefined
            : fromVaultPath(evidence.reportedLocation),
          read,
        ),
      ),
      field("Engine location", fromEngine(report.engineLocation, read)),
      field("Calling template", fromEngine(fromVaultPath(report.caller), read)),
      field("Repair target", fromHost(report.repairTarget)),
      field("Document section", fromHost(report.section)),
      BLANK,
      block("Cause", free.cause),
      BLANK,
      block("Source excerpt", free.excerpt),
      BLANK,
      block("Stack", free.stack),
      BLANK,
      field("Captured at", fromHost(report.capturedAt)),
      field("Trigger", fromHost(report.trigger)),
      field("Attempt", fromHost(report.sequence)),
      field("Template document", fromVaultPath(context.document)),
      field("Template language", fromHost(context.language)),
      field("Rendering root", fromHost(context.root)),
      field("Render options", renderOptions(identity)),
      field("Selection", reportSelection(identity, context)),
      field("Source revision", fromHost(identity.sourceRevision)),
      field("Snapshot revision", fromHost(identity.snapshotRevision)),
      field("ZotLit version", fromHost(context.zotlitVersion)),
      field("Host version", fromHost(context.hostVersion)),
      field("Engine version", fromHost(context.engineVersion)),
    ]);
  let free: FreeText = {
    message: fromEngine(evidence?.message, read),
    cause: fromEngine(evidence?.causes?.join("\n"), read),
    excerpt: fromTemplateSource(evidence?.context, read),
    stack: fromEngineStack(evidence?.stack, read),
  };
  let text = compose(free);
  for (const part of CUT_ORDER) {
    const over = text.length - REPORT_MAX_LENGTH;
    const value = free[part];
    if (over <= 0) return text;
    if (value === undefined || value.length === 0) continue;
    free = { ...free, [part]: cut(value, over) };
    text = compose(free);
  }
  return text.length <= REPORT_MAX_LENGTH
    ? text
    : `${text.slice(0, REPORT_MAX_LENGTH - CUT.length)}${CUT}`;
}
