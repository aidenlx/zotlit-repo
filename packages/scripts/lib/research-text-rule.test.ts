import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import {
  RESEARCH_TEXT_MESSAGES as MESSAGES,
  researchTextSink,
} from "./research-text-rule.ts";
import { checkRule } from "./zotlit-check.ts";

const PRELUDE = `import { Cause, Effect, Redacted } from "effect";
type LogText = string & { readonly "~zotlit/LogText": true };
declare class DurableObjectState { abort(reason?: string): void }
declare const ctx: DurableObjectState;
declare const logLibrary: (record: { readonly properties: object }) => void;
declare const failed: { readonly query: string; readonly params: readonly unknown[] };
declare const defect: unknown;
declare const title: string;
declare const count: number;
declare const mode: "copy" | "reflink";
declare const key: LogText;
declare const facts: { readonly errors: readonly LogText[]; readonly code?: LogText | number };
`;

const CASES: readonly (readonly [
  name: string,
  code: string,
  ...messages: string[],
])[] = [
  [
    "passes numbers, literals, facts, marked and redacted texts",
    "Effect.annotateLogs({ count, mode, facts, key, label: `${mode}:${count}`, title: Redacted.make(title) })",
  ],
  [
    "passes a helper of the file when each caller gives a named text",
    "const log = (fields: object) => Effect.annotateLogs(fields); log({ count }); log({ mode })",
  ],
  [
    "refuses the error object that ZotLit Query logged",
    "Effect.annotateLogs({ error: failed })",
    MESSAGES.value,
  ],
  [
    "refuses the printed cause of a defect",
    "Effect.annotateLogs({ cause: Cause.pretty(Cause.die(defect)) })",
    MESSAGES.value,
  ],
  [
    "refuses a text in a message, a span and a library record",
    "Effect.logDebug(`read ${title}`); Effect.withSpan('read', { attributes: { rows: [{ title }] } }); logLibrary({ properties: { ...{ title } } })",
    MESSAGES.value,
    MESSAGES.value,
    MESSAGES.value,
  ],
  [
    "refuses the message of a failure as an abort reason",
    "ctx.abort(`stopped: ${String(defect)}`)",
    MESSAGES.value,
  ],
  [
    "refuses the caller that gives a text to a helper",
    "const log = (fields: object, id: string) => Effect.annotateLogs({ id }); log({}, title)",
    MESSAGES.value,
  ],
  [
    "refuses a helper that other files can call",
    "export const log = (fields: Record<string, unknown>) => Effect.annotateLogs(fields)",
    MESSAGES.value,
  ],
  [
    "refuses the parameter of a callback",
    "const hooks = { onError: (error: string) => Effect.logError(error) }",
    MESSAGES.value,
  ],
  [
    "refuses a log function that is passed on",
    "Effect.tapError(Effect.fail(failed), Effect.logError)",
    MESSAGES.reference,
  ],
  ["refuses a cast to LogText", "title as LogText", MESSAGES.cast],
  [
    "refuses a text in a log whose level is a value, and that log passed on",
    "Effect.logWithLevel('Warn')(title); Effect.tapError(Effect.fail(failed), Effect.logWithLevel('Warn'))",
    MESSAGES.value,
    MESSAGES.reference,
  ],
  [
    "refuses an unknown error after a truth test, and passes an empty record",
    "if (defect) Effect.logError(defect); Effect.annotateLogs(count > 1 ? { count } : {})",
    MESSAGES.value,
  ],
  [
    "refuses a text on the console",
    "console.error('failed', count, title)",
    MESSAGES.value,
  ],
  [
    "refuses a tree that holds a text, and passes a tree of numbers",
    "interface Tree<T> { readonly value: T; readonly kids: readonly Tree<T>[] } declare const texts: Tree<string>; declare const counts: Tree<number>; Effect.annotateLogs({ counts }); Effect.annotateLogs({ texts })",
    MESSAGES.value,
  ],
  [
    "refuses a type that grows at each step",
    "interface Grows<T> { readonly next: Grows<readonly T[]> } declare const grows: Grows<number>; Effect.annotateLogs({ grows })",
    MESSAGES.value,
  ],
  [
    "refuses the caller that gives a text to a helper that calls itself",
    "const log = (fields: object, left: number): void => { Effect.annotateLogs(fields); if (left > 0) log(fields, left - 1) }; log({ count }, 1); log({ title }, 1)",
    MESSAGES.value,
  ],
];

it.each(CASES)("%s", async (_, code, ...messages) => {
  const findings = await checkRule(researchTextSink({ files: ["a.ts"] }), {
    compilerOptions: {
      paths: {
        effect: [
          fileURLToPath(new URL("index.d.ts", import.meta.resolve("effect"))),
        ],
      },
    },
    files: { "a.ts": `${PRELUDE}${code};\n` },
  });
  expect(findings.map(({ message }) => message)).toEqual(messages);
});
