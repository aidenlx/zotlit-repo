import { regex } from "@zotlit/config/regex";
import { DatabaseSync } from "node:sqlite";
import type { StatementSync } from "node:sqlite";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { WAVE_SIZE } from "#replica/wave.ts";

const RUN_LIMIT = 9;

const WRITE = regex.as<string, { names: { table: string } }>(
  "^\\s*(?:with\\b[\\s\\S]*?\\)\\s*)?(?:(?:insert|replace)(?:\\s+or\\s+\\w+)?\\s+into|update(?:\\s+or\\s+\\w+)?|delete\\s+from)\\s+\"?(?<table>[\\w.]+)\"?",
  "iu",
);
const RANGED = regex("from replicaBuild(?:Members|Search)\\b", "u");
const OWNED_ROWS = new Set([
  "itemData",
  "itemDataValues",
  "itemCreators",
  "creators",
  "itemTags",
  "tags",
  "itemRelations",
  "collectionItems",
  "replicaBuildMembers",
  "replicaBuildSearch",
]);

export interface MeterFinding {
  readonly kind: "rows" | "returned" | "records" | "run";
  readonly size: number;
  readonly sources: readonly string[];
}

type Measure = "records" | "rows" | null;

function measureOf(source: string): Measure {
  const table = WRITE.exec(source)?.groups.table;
  if (table === undefined || table.startsWith("temp.")) return null;
  if (OWNED_ROWS.has(table)) return "records";
  return RANGED.test(source) ? null : "rows";
}

function recordsIn(args: readonly unknown[]): number {
  let most = 0;
  for (const arg of args) {
    if (typeof arg !== "string" || !arg.startsWith("[")) continue;
    const values = JSON.parse(arg) as unknown;
    if (!Array.isArray(values)) continue;
    const owners = new Set(
      values.map((value) =>
        JSON.stringify(Array.isArray(value) ? value[0] : value),
      ),
    );
    most = Math.max(most, owners.size);
  }
  return most;
}

export interface StatementMeter {
  readonly take: () => MeterFinding[];
}

export function installStatementMeter({
  runs = true,
}: { readonly runs?: boolean } = {}): StatementMeter {
  const generator = Object.getPrototypeOf(
    Object.getPrototypeOf((function* () {})()),
  ) as { next: (...args: unknown[]) => unknown };
  let findings: MeterFinding[] = [];
  let depth = 0;
  let run: string[] = [];
  const resume = generator.next;
  let restore: (() => void) | undefined;
  beforeEach(() => {
    findings = [];
    generator.next = function (this: unknown, ...args: unknown[]) {
      depth++;
      try {
        return resume.apply(this, args);
      } finally {
        depth--;
        if (depth === 0) {
          if (runs && run.length > RUN_LIMIT)
            findings.push({ kind: "run", size: run.length, sources: run });
          run = [];
        }
      }
    };
    const prepare = Object.getOwnPropertyDescriptor(
      DatabaseSync.prototype,
      "prepare",
    )!.value as (this: DatabaseSync, source: string) => StatementSync;
    const spy = vi
      .spyOn(DatabaseSync.prototype, "prepare")
      .mockImplementation(function (this: DatabaseSync, source: string) {
        const statement = prepare.call(this, source);
        const measure = measureOf(source);
        const total =
          measure === "rows"
            ? prepare.call(this, "select total_changes() as n")
            : undefined;
        for (const method of ["all", "get", "run", "iterate"] as const) {
          const call = statement[method].bind(statement) as (
            ...args: unknown[]
          ) => never;
          statement[method] = ((...args: unknown[]) => {
            if (depth > 0) run.push(source);
            if (measure === null) return call(...args);
            const found = (kind: MeterFinding["kind"], size: number) => {
              if (size > WAVE_SIZE)
                findings.push({ kind, size, sources: [source] });
            };
            found("records", recordsIn(args));
            const before = Number(total?.get()?.["n"] ?? 0);
            const result: unknown = call(...args);
            if (measure === "rows") {
              found("rows", Number(total?.get()?.["n"] ?? 0) - before);
              if (Array.isArray(result)) found("returned", result.length);
            }
            return result;
          }) as never;
        }
        return statement;
      });
    restore = () => spy.mockRestore();
  });
  afterEach(() => {
    generator.next = resume;
    restore?.();
    depth = 0;
    run = [];
    expect(findings).toEqual([]);
  });
  return {
    take: () => {
      const taken = findings;
      findings = [];
      return taken;
    },
  };
}
