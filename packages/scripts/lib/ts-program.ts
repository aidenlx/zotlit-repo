import { dirname, resolve } from "node:path";
import type {
  FileReference,
  SourceFile,
  StringLiteralLikeNode,
} from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import { createFileSystemLayer } from "typescript/fs";
import type { AnyAPIRequestGenerator, Checker, Program } from "typescript/sync";
import { API, DiagnosticCategory } from "typescript/sync";

/** One compiler process of TypeScript 7, shared by each program that a check builds. */
export interface TsSession extends Disposable {
  /** Builds a program of `rootFiles` with tsconfig-style compiler options. */
  program(
    rootFiles: readonly string[],
    compilerOptions: Readonly<Record<string, unknown>>,
    overlay?: Readonly<Record<string, string>>,
  ): TsProgram;
}

export interface Edges {
  /** The program files that the file imports, references or augments. */
  readonly resolved: readonly string[];
  /** Each module name that the file asks for, resolved or not. */
  readonly asked: readonly string[];
}

export interface TsDiagnostic {
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  readonly pos: number;
  readonly code: number;
  /** The first line of the message. */
  readonly message: string;
}

export interface TsProgram extends Disposable {
  /** Each file of the program, as an absolute native path. */
  readonly files: ReadonlySet<string>;
  readonly checker: Checker;
  sourceFile(file: string): SourceFile | undefined;
  edges(file: string): Edges;
  /** Reads the edges of many files in a few round trips. */
  loadEdges(files: readonly string[]): void;
  /** The syntactic and semantic errors of `files`. */
  errors(files: readonly string[]): TsDiagnostic[];
}

const LIB_FILE = /[/\\]lib\.[\w.]+\.d\.ts$/u;

/**
 * Opens a compiler process. Raw `lib` and `target` strings crash the compiler
 * when they reach createProgram, so each program takes its options through
 * parseJsonConfigFileContent, which turns them into the compiler's values.
 */
export function openSession(cwd: string): TsSession {
  const api = new API({ cwd });
  return {
    program: (rootFiles, compilerOptions, overlay) =>
      createProgram(api, cwd, { rootFiles, compilerOptions, overlay }),
    [Symbol.dispose]: () => api.close(),
  };
}

/** Runs `use` in a session of its own, unless the caller passes one. */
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
  const parsed = api.parseJsonConfigFileContent(
    { files: rootFiles, compilerOptions },
    { configDirectory: cwd },
  );
  // Files that exist only in memory, such as the cases of a test, lie over
  // the disk in a snapshot of their own.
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
  // One request for each import is slow; a batch of them is one round trip.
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
    for (const file of wanted) edges.set(file, { resolved: [], asked: [] });
    const asts = api.batch(
      ...sources.map((file) => program.getSourceFile.gen(file)),
    );
    const lookups: { file: string; asked?: string }[] = [];
    const requests: AnyAPIRequestGenerator[] = [];
    sources.forEach((file, i) => {
      const source = asts[i];
      if (!source) return;
      // `declare global` is a module augmentation too, but names no module.
      for (const specifier of [
        ...source.imports,
        ...source.moduleAugmentations,
      ].filter(
        (node): node is StringLiteralLikeNode =>
          node.kind === SyntaxKind.StringLiteral ||
          node.kind === SyntaxKind.NoSubstitutionTemplateLiteral,
      )) {
        lookups.push({ file, asked: specifier.text });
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
    lookups.forEach(({ file, asked }, i) => {
      if (asked !== undefined) (edges.get(file)!.asked as string[]).push(asked);
      const path = inProgram(results[i]?.resolvedFileName);
      if (path) add(file, path);
    });
  };
  function add(file: string, path: string) {
    const found = edges.get(file)!.resolved as string[];
    if (path !== file && !found.includes(path)) found.push(path);
  }
  const diagnostics = new Map<string, TsDiagnostic[]>();
  return {
    files,
    checker: program.getProject().checker,
    sourceFile,
    loadEdges,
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
