import { Array as Arr } from "effect";

import { MissingTemplateError, TemplateError } from "@zotlit/templates/facade";
import { errorClassName } from "@zotlit/templates/template-errors";
import { templateParseFailure } from "@zotlit/templates/template-parse";
import type { TemplateParseFailure } from "@zotlit/templates/template-parse";

import type {
  RenderCaller,
  RenderDiagnostic,
  RenderEngineLocation,
  RenderIdentity,
} from "./render-diagnostic.ts";

export const REPORT_UNAVAILABLE = "unavailable";

/** The copied report is at most this many characters long. */
export const REPORT_MAX_LENGTH = 12_000;

const MESSAGE_LEFT_OUT =
  "left out of this copy, because it can contain your Zotero data. In the Template Workbench, open Problems → Technical details to read it on your computer.";
const NAME_LEFT_OUT = "[a template name from your data]";
const CUT = "\n[cut to the report limit]";

declare const reportTextBrand: unique symbol;

/**
 * Text that the copied report may hold. Only the mints of this module make it,
 * and each names where its text comes from.
 */
export type ReportText = string & { readonly [reportTextBrand]: true };

/** Text that the host computes without template data: a code, a revision, a key, a version, a time. */
function fromHost(value: string | number | undefined): ReportText | undefined {
  return value === undefined ? undefined : (String(value) as ReportText);
}

/** A vault path: the report keeps the file name, and the folders stay local. */
function fromVaultPath(path: string | undefined): ReportText | undefined {
  return path === undefined
    ? undefined
    : (path.slice(path.lastIndexOf("/") + 1) as ReportText);
}

/** An offset range in the template source, which the host computes. */
export function reportOffset(range: {
  readonly from: number;
  readonly to: number;
}): ReportText {
  return `offset ${range.from}-${range.to}` as ReportText;
}

/** The template whose source the failed attempt read. */
export interface FailedTemplate {
  readonly source: string;
  readonly profileId?: string;
}

/**
 * What the copied report may print of a failure. It is made where the failure
 * is caught: only a parse of a template source gives the engine's message.
 */
export interface PublicEvidence {
  /** The engine's message of a failed parse of a template source. */
  readonly message?: ReportText;
  /** The classes of the error chain, from a fixed list. */
  readonly classes: readonly ReportText[];
  readonly location?: ReportText;
  readonly caller?: ReportText;
  /** Lines that our code cuts from a template source, at the position of the failure. */
  readonly excerpt?: ReportText;
}

const PROFILE_PARTS = new Set(["body", "managed", "annotation", "filename"]);
const FIXED_TEMPLATES = new Set(["annotation", "citation"]);

/** A template name, when the template source writes it; else a fixed placeholder. */
function publicName(
  name: string,
  template: FailedTemplate | undefined,
): ReportText {
  if (FIXED_TEMPLATES.has(name)) return name as ReportText;
  if (template === undefined) return NAME_LEFT_OUT as ReportText;
  const { source, profileId } = template;
  const part = profileId === undefined ? undefined : `${profileId}:`;
  if (
    part !== undefined &&
    name.startsWith(part) &&
    PROFILE_PARTS.has(name.slice(part.length)) &&
    source.includes(profileId!)
  )
    return name as ReportText;
  const written = ['"', "'", "`"].some((quote) =>
    source.includes(`${quote}${name}${quote}`),
  );
  return (written ? name : NAME_LEFT_OUT) as ReportText;
}

interface LiquidToken {
  readonly file?: string;
  readonly input: string;
  readonly begin: number;
}

function liquidToken(error: Error): LiquidToken | undefined {
  const token: unknown = (error as { token?: unknown }).token;
  if (token === null || typeof token !== "object") return undefined;
  const { file, input, begin } = token as Record<string, unknown>;
  return typeof input === "string" && typeof begin === "number"
    ? { ...(typeof file === "string" ? { file } : {}), input, begin }
    : undefined;
}

function position(
  source: string,
  offset: number,
): { line: number; column: number } {
  const before = source.slice(0, offset);
  return {
    line: before.split("\n").length,
    column: offset - (before.lastIndexOf("\n") + 1) + 1,
  };
}

/** Lines of a template source around an offset, with a caret: cut by this code, never taken from engine text. */
function sourceExcerpt(source: string, offset: number): ReportText {
  const { line, column } = position(source, offset);
  const lines = source.split("\n");
  const first = Math.max(line - 2, 1);
  const last = Math.min(line + 2, lines.length);
  const width = String(last).length;
  const out: string[] = [];
  for (let at = first; at <= last; at++) {
    const prefix = `${at === line ? ">> " : "   "}${String(at).padStart(width)}| `;
    out.push(`${prefix}${lines[at - 1]}`);
    if (at === line) out.push(`${" ".repeat(prefix.length + column - 1)}^`);
  }
  return out.join("\n") as ReportText;
}

function publicCaller(chain: readonly Error[]): ReportText | undefined {
  for (const link of chain) {
    const path: unknown = (link as { documentPath?: unknown }).documentPath;
    if (typeof path === "string" && path.endsWith(".md"))
      return fromVaultPath(path);
  }
  return undefined;
}

function classesOf(chain: readonly Error[]): readonly ReportText[] {
  return chain.map((link) => errorClassName(link) as ReportText);
}

/**
 * A failure caught where it was raised while a template ran with data. The
 * report prints no engine text of it: the error classes, the position the
 * engine gives, and lines cut from the template source when the failing token
 * reads a part of that source. Eta runtime and JSON-e failures give no position.
 */
function runtimeEvidence(
  error: unknown,
  template: FailedTemplate | undefined,
): PublicEvidence {
  const parsed = templateParseFailure(error);
  if (parsed !== undefined) return parsedEvidence(error, parsed, template);
  const chain = errorChain(error);
  const missing = chain.find(
    (link): link is MissingTemplateError =>
      link instanceof MissingTemplateError,
  );
  const token = missing
    ? undefined
    : chain.map(liquidToken).find((found) => found?.file !== undefined);
  const at =
    token === undefined || template === undefined
      ? -1
      : template.source.indexOf(token.input);
  const unique =
    at >= 0 && template!.source.indexOf(token!.input, at + 1) === -1;
  const wrapper = chain.find(
    (link): link is TemplateError =>
      link instanceof TemplateError && !(link instanceof MissingTemplateError),
  );
  const location =
    token === undefined
      ? wrapper === undefined
        ? undefined
        : publicName(wrapper.templateName, template)
      : (`${publicName(token.file!, template)}:${position(token.input, token.begin).line}:${position(token.input, token.begin).column}` as ReportText);
  const caller = publicCaller(chain);
  return {
    // ZotLit's own message, built from the one field of the class.
    ...(missing === undefined
      ? {}
      : {
          message:
            `Template "${publicName(missing.templateName, template)}" not found` as ReportText,
        }),
    classes: classesOf(chain),
    ...(location === undefined ? {} : { location }),
    ...(caller === undefined ? {} : { caller }),
    ...(unique
      ? { excerpt: sourceExcerpt(template!.source, at + token!.begin) }
      : {}),
  };
}

function parsedEvidence(
  error: unknown,
  parsed: TemplateParseFailure,
  template: FailedTemplate | undefined,
): PublicEvidence {
  const { source, offset, name } = parsed;
  const where =
    name === undefined
      ? undefined
      : offset === undefined
        ? publicName(name, template)
        : (`${publicName(name, template)}:${position(source, offset).line}:${position(source, offset).column}` as ReportText);
  return {
    message: parsed.message as ReportText,
    classes: classesOf(errorChain(error)),
    ...(where === undefined ? {} : { location: where }),
    ...(offset === undefined ? {} : { excerpt: sourceExcerpt(source, offset) }),
  };
}

/** What the Workbench Problems area and the local CLI read: the raw engine text. */
export interface EngineEvidence {
  readonly message: string;
  readonly name?: string;
  readonly stack?: string;
  readonly causes?: readonly string[];
  readonly context?: string;
  readonly reportedLocation?: string;
  /** What the copied report may print; absent, the report prints no engine text. */
  readonly public?: PublicEvidence;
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

/** The part of a report that the copied text is made from. */
export interface PublicRenderReport {
  readonly code: string;
  readonly public?: PublicEvidence;
  readonly repairTarget?: string;
  readonly section?: string;
  readonly capturedAt: string;
  readonly trigger: "explicit" | "automatic";
  readonly sequence?: number;
  readonly identity: RenderIdentity;
  readonly context: WorkbenchReportContext;
}

/** A captured report: the public part, and the raw evidence that stays local. */
export interface RenderReport extends PublicRenderReport {
  readonly evidence?: EngineEvidence;
  readonly engineLocation?: string;
  readonly caller?: string;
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

function localEvidence(error: unknown): Omit<EngineEvidence, "public"> {
  const chain = errorChain(error);
  const head = chain[0];
  if (head === undefined) return { message: String(error) };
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
  };
}

/**
 * The engine's own account of a failure caught while a template renders: the
 * raw text for the researcher's own screen, and the public part for the copied
 * report. The public part has the engine's message only when the error itself
 * comes from a parse of a template source (`parseTemplateSource`).
 */
export function engineEvidence(
  error: unknown,
  template?: FailedTemplate,
): EngineEvidence {
  return { ...localEvidence(error), public: runtimeEvidence(error, template) };
}

/**
 * The account of a failure caught at a call that parses a template document,
 * before any template data is in scope: the copied report keeps its message.
 * Call it only at such a parse.
 */
export function parseEvidence(
  error: unknown,
  { source, offset }: { readonly source: string; readonly offset?: number },
): EngineEvidence {
  const local = localEvidence(error);
  return {
    ...local,
    public: {
      message: local.message as ReportText,
      classes: classesOf(errorChain(error)),
      ...(offset === undefined
        ? {}
        : { excerpt: sourceExcerpt(source, offset) }),
    },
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
    ...(diagnostic.evidence?.public === undefined
      ? {}
      : { public: diagnostic.evidence.public }),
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
  "Calling template",
  "Repair target",
  "Document section",
  "Cause",
  "Source excerpt",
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
}

/** When the report is too long, the excerpt is cut first and the engine message last. */
const CUT_ORDER = ["excerpt", "cause", "message"] as const;

function cut(text: ReportText, by: number): ReportText {
  return `${text.slice(0, Math.max(0, text.length - by - CUT.length))}${CUT}` as ReportText;
}

/**
 * The copied report. It reads only the public part of a report, and each of
 * its lines is ReportText.
 */
export function formatRenderReport(report: PublicRenderReport): string {
  const { identity, context } = report;
  const evidence = report.public;
  const compose = (free: FreeText) =>
    joinReport([
      TITLE,
      BLANK,
      free.message === undefined && evidence !== undefined
        ? (`Engine message: ${MESSAGE_LEFT_OUT}` as ReportText)
        : block("Engine message", free.message),
      BLANK,
      field("Problem code", fromHost(report.code)),
      field("Engine name", evidence?.classes[0]),
      field("Reported location", evidence?.location),
      field("Calling template", evidence?.caller),
      field("Repair target", fromHost(report.repairTarget)),
      field("Document section", fromHost(report.section)),
      BLANK,
      block("Cause", free.cause),
      BLANK,
      block("Source excerpt", free.excerpt),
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
  const causes = evidence?.classes.slice(1) ?? [];
  let free: FreeText = {
    ...(evidence?.message === undefined ? {} : { message: evidence.message }),
    ...(causes.length === 0 ? {} : { cause: causes.join("\n") as ReportText }),
    ...(evidence?.excerpt === undefined ? {} : { excerpt: evidence.excerpt }),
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
