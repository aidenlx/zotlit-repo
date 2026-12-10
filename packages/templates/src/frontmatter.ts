import type { Liquid } from "liquidjs";
import { Context, toValueSync, Value } from "liquidjs";
import { stringify as stringifyYaml } from "yaml";

import { basename } from "./basename.ts";
import type {
  FrontmatterField,
  FrontmatterLanguage,
  FrontmatterMergeStrategy,
} from "./constants.ts";
import type { FrontmatterJsonValue } from "./frontmatter-json-e.ts";
import {
  assertFrontmatterOutputDomain,
  assertFrontmatterSpreadOutput,
  ManagedFrontmatterError,
  renderJsonEFrontmatterValue,
} from "./frontmatter-json-e.ts";
import type { EvaluatedFrontmatterField } from "./frontmatter-merge.ts";
import { FRONTMATTER_ABSENT } from "./frontmatter-merge.ts";
import type { JavaScriptConsent } from "./javascript-consent.ts";
import type { ManagedFrontmatterEntry } from "./literature-note-template.ts";

export {
  FrontmatterJsonEError,
  renderJsonEFrontmatterValue,
} from "./frontmatter-json-e.ts";
export type {
  FrontmatterJsonValue,
  RenderJsonEFrontmatterValueOptions,
} from "./frontmatter-json-e.ts";
export { FRONTMATTER_ABSENT } from "./frontmatter-merge.ts";

type BasenameHelper = (path: string, ext?: string) => string;
type FrontmatterEvaluator = (zt: object, basename: BasenameHelper) => unknown;

export interface CompiledFrontmatterField {
  key: string;
  fn: FrontmatterEvaluator;
  merge: FrontmatterMergeStrategy;
}

type ManagedFrontmatterEvaluator = (
  zt: object,
  operationTimestamp: Temporal.Instant,
) => unknown;

export type CompiledManagedFrontmatterEntry = {
  readonly position: number;
  readonly merge: FrontmatterMergeStrategy;
} & (
  | { readonly key: string; readonly fn: ManagedFrontmatterEvaluator }
  | {
      readonly key: undefined;
      readonly fn: (
        zt: object,
        operationTimestamp: Temporal.Instant,
      ) => Record<string, FrontmatterJsonValue> | typeof FRONTMATTER_ABSENT;
    }
);

export interface CompiledManagedFrontmatter {
  readonly compiled: readonly CompiledManagedFrontmatterEntry[];
  readonly inertKeys: readonly string[];
}

export interface ManagedFrontmatterEvaluationError {
  readonly key: string;
  readonly position: number;
  readonly error: unknown;
}

export interface ManagedFrontmatterEvaluation {
  readonly values: readonly EvaluatedFrontmatterField[];
  readonly keys: readonly string[];
  readonly errors: readonly ManagedFrontmatterEvaluationError[];
}

export interface CompileFrontmatterOptions {
  liquid: Liquid;
  javascript: JavaScriptConsent | undefined;
}

export interface CompiledFrontmatter {
  compiled: CompiledFrontmatterField[];
  inertKeys: string[];
}

export function compileManagedFrontmatterEntries(
  entries: readonly ManagedFrontmatterEntry[],
  options: CompileFrontmatterOptions,
): CompiledManagedFrontmatter {
  const compiled: CompiledManagedFrontmatterEntry[] = [];
  const inertKeys: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const position = index + 1;
    if ("js" in entry) {
      if (!options.javascript) {
        inertKeys.push(entry.key ?? `entry #${position}`);
        continue;
      }
      const evaluator = toEvaluator(entry.js, options.javascript);
      if (entry.key === undefined)
        compiled.push({
          key: undefined,
          position,
          merge: entry.merge,
          fn: (zt) => {
            const value = evaluator(zt, basename);
            assertFrontmatterSpreadOutput(value, position);
            return value;
          },
        });
      else
        compiled.push({
          key: entry.key,
          position,
          merge: entry.merge,
          fn: (zt) => evaluator(zt, basename),
        });
      continue;
    }
    if (entry.key === undefined && "value" in entry) {
      compiled.push({
        key: undefined,
        position,
        merge: entry.merge,
        fn: (zt, operationTimestamp) =>
          renderJsonEFrontmatterValue(entry.value, {
            position,
            zt,
            operationTimestamp,
          }),
      });
      continue;
    }

    let fn: ManagedFrontmatterEvaluator;
    if ("expr" in entry) {
      const evaluator = toLiquidEvaluator(entry.expr, options.liquid);
      fn = (zt) => evaluator(zt, basename);
    } else {
      fn = (zt, operationTimestamp) =>
        renderJsonEFrontmatterValue(entry.value, {
          key: entry.key,
          position,
          zt,
          operationTimestamp,
        });
    }
    if (entry.key !== undefined) {
      compiled.push({ key: entry.key, position, merge: entry.merge, fn });
    }
  }
  return { compiled, inertKeys };
}

export function evalManagedFrontmatterEntries(
  entries: readonly CompiledManagedFrontmatterEntry[],
  zt: object,
  operationTimestamp: Temporal.Instant,
): ManagedFrontmatterEvaluation {
  const values: EvaluatedFrontmatterField[] = [];
  const keys = new Set<string>();
  const errors: ManagedFrontmatterEvaluationError[] = [];
  for (const entry of entries) {
    try {
      if (entry.key === undefined) {
        const value = entry.fn(zt, operationTimestamp);
        if (value === FRONTMATTER_ABSENT) continue;
        for (const [key, generated] of Object.entries(value)) {
          values.push({
            key,
            merge: entry.merge,
            value: generated,
            position: entry.position,
          });
          keys.add(key);
        }
        continue;
      }
      const value = entry.fn(zt, operationTimestamp);
      if (value !== undefined && value !== FRONTMATTER_ABSENT) {
        assertFrontmatterOutputDomain(value);
        keys.add(entry.key);
      }
      values.push({
        key: entry.key,
        merge: entry.merge,
        value,
        position: entry.position,
      });
    } catch (cause) {
      const error =
        cause instanceof ManagedFrontmatterError
          ? cause
          : new ManagedFrontmatterError(
              entry,
              `failed evaluation: ${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
      const key =
        entry.key ??
        (error.key === undefined
          ? `entry #${entry.position}`
          : `'${error.key}' (entry #${entry.position})`);
      errors.push({ key, position: entry.position, error });
    }
  }
  return { values, keys: [...keys], errors };
}

export function compileFrontmatterFields(
  fields: readonly FrontmatterField[],
  options: CompileFrontmatterOptions,
): CompiledFrontmatter {
  const compiled: CompiledFrontmatterField[] = [];
  const inertKeys: string[] = [];
  for (const field of fields) {
    if (!field.key) continue;
    if (field.language === "javascript") {
      if (!options.javascript) {
        inertKeys.push(field.key);
        continue;
      }
      compiled.push({
        key: field.key,
        fn: toEvaluator(field.expr, options.javascript),
        merge: field.merge,
      });
    } else {
      compiled.push({
        key: field.key,
        fn: toLiquidEvaluator(field.expr, options.liquid),
        merge: field.merge,
      });
    }
  }
  return { compiled, inertKeys };
}

function compileExpr(
  expr: string,
  _consent: JavaScriptConsent,
): FrontmatterEvaluator {
  // oxlint-disable-next-line no-implied-eval -- frontmatter expressions are JavaScript that the user writes in the template, and compiling them is the feature
  return new Function(
    "zt",
    "basename",
    `return (${expr}\n);`,
  ) as FrontmatterEvaluator;
}

function toEvaluator(
  expr: string,
  consent: JavaScriptConsent,
): FrontmatterEvaluator {
  try {
    return compileExpr(expr, consent);
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

function toLiquidEvaluator(expr: string, liquid: Liquid): FrontmatterEvaluator {
  try {
    const value = new Value(expr, liquid);
    return (zt) =>
      toValueSync(value.value(new Context({ zt }, liquid.options)));
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

export function validateFrontmatterExpr(
  expr: string,
  language: FrontmatterLanguage,
  { liquid, javascript }: CompileFrontmatterOptions,
): string | null {
  try {
    if (language === "liquid") new Value(expr, liquid);
    else if (javascript) compileExpr(expr, javascript);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function evalFrontmatterFields(
  fields: readonly Pick<CompiledFrontmatterField, "key" | "fn">[],
  zt: object,
  onError?: (key: string, error: unknown) => void,
): Record<string, unknown> {
  const fm: Record<string, unknown> = { __proto__: null };
  for (const field of fields) {
    try {
      const value = field.fn(zt, basename);
      if (value !== undefined) defineFrontmatterValue(fm, field.key, value);
    } catch (error) {
      onError?.(field.key, error);
    }
  }
  return fm;
}

export function stringifyFrontmatterInOrder(
  values: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string {
  const ordered = new Map<string, unknown>();
  for (const key of keys) {
    if (Object.hasOwn(values, key)) ordered.set(key, values[key]);
  }
  for (const key of Object.keys(values)) {
    if (!ordered.has(key)) ordered.set(key, values[key]);
  }
  return stringifyYaml(ordered);
}

function defineFrontmatterValue(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export { basename };
export type { FrontmatterField, FrontmatterLanguage } from "./constants.ts";
