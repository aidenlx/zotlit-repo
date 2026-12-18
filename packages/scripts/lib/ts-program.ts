import { dirname, resolve } from "node:path";
import type {
  FileReference,
  PathKey,
  SourceFile,
  StringLiteralLikeNode,
} from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import { createFileSystemLayer } from "typescript/fs";
import type { AnyAPIRequestGenerator, Checker, Program } from "typescript/sync";
import { API, DiagnosticCategory } from "typescript/sync";

import { regex } from "@zotlit/config/regex";

export interface TsSession extends Disposable {
  program(
    rootFiles: readonly string[],
    compilerOptions: Readonly<Record<string, unknown>>,
    overlay?: Readonly<Record<string, string>>,
  ): TsProgram;
}

export interface Edges {
  readonly resolvedFiles: readonly string[];
  readonly specifiers: readonly string[];
}

export interface TsDiagnostic {
  readonly file: string;
  readonly line: number;
  readonly pos: number;
  readonly code: number;
  readonly message: string;
}

export interface TsProgram extends Disposable {
  readonly files: ReadonlySet<string>;
  readonly checker: Checker;
  isDefaultLibrary(path: PathKey): boolean;
  sourceFile(file: string): SourceFile | undefined;
  edges(file: string): Edges;
  loadEdges(files: readonly string[]): void;
  errors(files: readonly string[]): TsDiagnostic[];
  missingTypes(): string[];
}

const LIB_FILE = /[/\\]lib\.[\w.]+\.d\.ts$/u;
const TYPE_NOT_FOUND = 2688;
const QUOTED_NAME = regex("'(?<name>[^']+)'");

export function openSession(cwd: string): TsSession {
  const api = new API({ cwd });
  return {
    program: (rootFiles, compilerOptions, overlay) =>
      createProgram(api, cwd, { rootFiles, compilerOptions, overlay }),
    [Symbol.dispose]: () => api.close(),
  };
}

export function withSession<T>(
  cwd: string,
  session: TsSession | undefined,
  use: (session: TsSession) => T,
): T {
  if (session) return use(session);
  using own = openSession(cwd);
  return use(own);
}

interface ProgramRequest {
  readonly rootFiles: readonly string[];
  readonly compilerOptions: Readonly<Record<string, unknown>>;
  readonly overlay: Readonly<Record<string, string>> | undefined;
}

function createProgram(
  api: API,
  cwd: string,
  { rootFiles, compilerOptions, overlay }: ProgramRequest,
): TsProgram {
  // Raw `lib` and `target` strings crash the compiler when they reach
  // createProgram; parseJsonConfigFileContent turns them into its values.
  const parsed = api.parseJsonConfigFileContent(
    { files: rootFiles, compilerOptions },
    { configDirectory: cwd },
  );
  const snapshot = overlay
    ? api.createSnapshot({
        fileSystem: createFileSystemLayer(Object.entries(overlay)),
        createPrograms: [
          { rootFiles: parsed.fileNames, compilerOptions: parsed.options },
        ],
      })
    : undefined;
  const program: Program =
    snapshot?.operation.createdPrograms[0] ??
    api.createProgram(parsed.fileNames, parsed.options);
  const files = new Set(
    program.getSourceFileNames().map((file) => resolve(file)),
  );
  const edges = new Map<string, Edges>();
  const sourceFile = (file: string) => program.getSourceFile(file);
  const inProgram = (file: string | undefined) => {
    if (file === undefined) return undefined;
    const path = resolve(file);
    return files.has(path) ? path : undefined;
  };
  const loadEdges = (list: readonly string[]) => {
    const wanted = list.filter((file) => !edges.has(file));
    const named = wanted.filter((file) => LIB_FILE.test(file));
    const metadata = api.batch(
      ...named.map((file) => program.getSourceFileMetadata.gen(file)),
    );
    const libraries = new Set(
      named.filter((_, i) => metadata[i]?.isDefaultLibrary === true),
    );
    const sources = wanted.filter((file) => !libraries.has(file));
    for (const file of wanted)
      edges.set(file, { resolvedFiles: [], specifiers: [] });
    const asts = api.batch(
      ...sources.map((file) => program.getSourceFile.gen(file)),
    );
    const lookups: { file: string; specifier?: string }[] = [];
    const requests: AnyAPIRequestGenerator[] = [];
    sources.forEach((file, i) => {
      const source = asts[i];
      if (!source) return;
      for (const specifier of [
        ...source.imports,
        ...source.moduleAugmentations,
      ].filter(isModuleNameLiteral)) {
        lookups.push({ file, specifier: specifier.text });
        requests.push(
          program.getResolvedModuleFromModuleSpecifier.gen(specifier, file),
        );
      }
      for (const directive of source.typeReferenceDirectives) {
        lookups.push({ file });
        requests.push(
          program.getResolvedTypeReferenceDirectiveFromTypeReferenceDirective.gen(
            directive,
            file,
          ),
        );
      }
      for (const reference of source.referencedFiles) {
        const path = referencedFile(file, reference, files);
        if (path) add(file, path);
      }
    });
    const results = api.batch(...requests) as readonly (
      | { readonly resolvedFileName?: string }
      | undefined
    )[];
    lookups.forEach(({ file, specifier }, i) => {
      if (specifier !== undefined)
        (edges.get(file)!.specifiers as string[]).push(specifier);
      const path = inProgram(results[i]?.resolvedFileName);
      if (path) add(file, path);
    });
  };
  function add(file: string, path: string) {
    const found = edges.get(file)!.resolvedFiles as string[];
    if (path !== file && !found.includes(path)) found.push(path);
  }
  const diagnostics = new Map<string, TsDiagnostic[]>();
  return {
    files,
    checker: program.getProject().checker,
    isDefaultLibrary: (path) =>
      program.getSourceFileMetadataByPath(path)?.isDefaultLibrary === true,
    sourceFile,
    loadEdges,
    missingTypes: () =>
      program
        .getProgramDiagnostics()
        .filter(({ code, fileName }) => code === TYPE_NOT_FOUND && !fileName)
        .map(({ text }) => QUOTED_NAME.exec(text ?? "")?.groups.name ?? ""),
    edges(file) {
      if (!edges.has(file)) loadEdges([file]);
      return edges.get(file)!;
    },
    errors(list) {
      const wanted = list.filter((file) => !diagnostics.has(file));
      if (wanted.length > 0) {
        for (const file of wanted) diagnostics.set(file, []);
        for (const { fileName, pos, startPosition, code, text, category } of [
          ...program.getSyntacticDiagnostics(wanted),
          ...program.getSemanticDiagnostics(wanted),
        ]) {
          if (
            category !== (DiagnosticCategory.Error as number) ||
            fileName === undefined
          )
            continue;
          diagnostics.get(resolve(fileName))?.push({
            file: resolve(fileName),
            line: (startPosition?.line ?? 0) + 1,
            pos,
            code,
            message: (text ?? "").split("\n")[0]!,
          });
        }
      }
      return list
        .flatMap((file) => diagnostics.get(file) ?? [])
        .toSorted((a, b) =>
          compare(a.file, b.file) !== 0
            ? compare(a.file, b.file)
            : a.pos !== b.pos
              ? a.pos - b.pos
              : a.code - b.code,
        );
    },
    [Symbol.dispose]: () => {
      program.dispose();
      snapshot?.dispose();
    },
  };
}

/** A module name, unlike the identifier of a `declare global` augmentation. */
function isModuleNameLiteral(node: {
  readonly kind: SyntaxKind;
}): node is StringLiteralLikeNode {
  return (
    node.kind === SyntaxKind.StringLiteral ||
    node.kind === SyntaxKind.NoSubstitutionTemplateLiteral
  );
}

function referencedFile(
  file: string,
  reference: FileReference,
  files: ReadonlySet<string>,
): string | undefined {
  const base = resolve(dirname(file), reference.fileName);
  return [base, `${base}.ts`, `${base}.tsx`, `${base}.d.ts`].find((path) =>
    files.has(path),
  );
}

function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
