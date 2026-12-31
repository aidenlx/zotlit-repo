import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { regex } from "@zotlit/config/regex";

const TLC =
  "http:tla2tools[url=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar,checksum=sha256:936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88]@1.7.4";
const JAVA = "java@temurin-25";

const mise = (...args: string[]) =>
  execFileSync("mise", args, { encoding: "utf8" }).trim();

const TOKEN = regex(
  '"(?:[^"\\\\]|\\\\.)*"|<<|>>|[\\[\\]{}]|\\w+ \\|->|TRUE|FALSE',
  "g",
);
const JSON_OF: Record<string, string> = {
  "[": "{",
  "]": "}",
  "{": "[",
  "}": "]",
  "<<": "[",
  ">>": "]",
  TRUE: "true",
  FALSE: "false",
};

/** A TLA+ value as JSON: a set and a sequence become an array. A function that is no record is not read. */
export const tlaValue = (text: string): unknown =>
  JSON.parse(
    text.replaceAll(TOKEN, (token) =>
      token.endsWith(" |->")
        ? `"${token.slice(0, -4)}":`
        : (JSON_OF[token] ?? token),
    ),
  );

const EDGE = regex(
  '^(?<from>-?\\d+) -> (?<to>-?\\d+) \\[label="(?<action>\\w+)"',
);
const NODE = regex('^(?<id>-?\\d+) \\[label="(?<label>(?:[^"\\\\]|\\\\.)*)"');

const ESCAPED = regex("\\\\(?<char>.)", "g");

function variablesOf(label: string): Record<string, string> {
  const text = label.replaceAll("\\n", "\n").replaceAll(ESCAPED, "$<char>");
  return Object.fromEntries(
    text.split(/^\/\\ /m).flatMap((part) => {
      const [name = "", ...value] = part.split(" = ");
      return value.length === 0 ? [] : [[name, value.join(" = ").trim()]];
    }),
  );
}

export interface TlcStep {
  readonly from: string;
  readonly action: string;
  readonly to: string;
}

export interface TlcGraph<S> {
  /** By the id of TLC. The first one is a start. */
  readonly states: ReadonlyMap<string, S>;
  readonly steps: readonly TlcStep[];
  /** The value of `print` in each state, as TLA+ text, in no order. */
  readonly printed: readonly string[];
}

export interface TlcOptions<S> {
  readonly folder: string;
  readonly module: string;
  /** The text of a `.cfg`. */
  readonly config: string;
  /** Reads one state from the TLA+ text of each variable. */
  readonly read: (variables: Readonly<Record<string, string>>) => S;
  readonly print?: string;
}

export async function tlcGraph<S>({
  folder,
  module,
  config,
  read,
  print,
}: TlcOptions<S>): Promise<TlcGraph<S>> {
  mise("install", "--quiet", JAVA, TLC);
  const java = mise("which", "java", "--tool", JAVA);
  const jar = join(mise("where", TLC), "tla2tools.jar");
  const run = await mkdtemp(join(tmpdir(), "zotlit-tlc-"));
  try {
    const rule = print === undefined ? "" : "\nINVARIANT Printed\n";
    await writeFile(join(run, "Run.cfg"), config + rule);
    await writeFile(
      join(run, "Run.tla"),
      `---- MODULE Run ----\nEXTENDS ${module}, TLC\nPrinted == PrintT(ToString(${print ?? "TRUE"}))\n====\n`,
    );
    const dot = join(run, "graph.dot");
    const options = ["-workers", "auto", "-metadir", run, "-config", "Run.cfg"];
    const output = execFileSync(
      java,
      [
        `-DTLA-Library=${folder}`,
        "-cp",
        jar,
        "tlc2.TLC",
        ...options,
        "-dump",
        "dot,actionlabels",
        dot,
        "Run.tla",
      ],
      {
        cwd: run,
        encoding: "utf8",
        maxBuffer: Infinity,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const states = new Map<string, S>();
    const steps: TlcStep[] = [];
    for await (const line of createInterface({
      input: createReadStream(dot),
    })) {
      const edge = EDGE.exec(line)?.groups;
      const node = edge ? undefined : NODE.exec(line)?.groups;
      if (edge) steps.push({ ...edge });
      else if (node && !states.has(node.id))
        states.set(node.id, read(variablesOf(node.label)));
    }
    // PrintT writes a string in quotes on a line of its own.
    const printed = output
      .split("\n")
      .filter((line) => line.startsWith('"'))
      .map((line) => JSON.parse(line) as string);
    return { states, steps, printed };
  } finally {
    await rm(run, { recursive: true, force: true });
  }
}
