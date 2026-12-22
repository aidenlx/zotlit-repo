/** Oxlint starts one mapper for each tsconfig, so the answers stay on disk between processes. */
import { createHash } from "node:crypto";
import {
  globSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "../..");
// Outside this package: Turborepo also hashes its files through the link in skills/node_modules.
const cache = join(root, "../../node_modules/.cache/zotlit-sql.json");

const inputsHash = createHash("sha256").update(process.version);
for (const input of [
  ...globSync("scripts/sql/*.ts", { cwd: root }).toSorted(),
  "src/replica/schema.ts",
  "src/replica/sync-tables.ts",
  "src/search/ddl.ts",
  "src/search/unit-limits.ts",
  "../config/sql-module.ts",
  "../db-testing/src/scenario/index.ts",
  "../scripts/lib/fixture/pristine-zotero.sqlite.gz",
  "node_modules/reylo/package.json",
])
  inputsHash.update(readFileSync(join(root, input)));
const key = inputsHash.digest("hex");

interface Cache {
  readonly key: string;
  readonly answers: Record<string, { source: string; answer: unknown }>;
}

function read(): Cache["answers"] {
  try {
    const saved = JSON.parse(readFileSync(cache, "utf8")) as Cache;
    return saved.key === key ? saved.answers : {};
  } catch {
    return {};
  }
}

const answers = read();
let timer: NodeJS.Timeout | undefined;

export function save(): void {
  if (timer === undefined) return;
  clearTimeout(timer);
  timer = undefined;
  // Mappers write at the same time. An answer that one of them loses is one more miss.
  Object.assign(answers, { ...read(), ...answers });
  mkdirSync(dirname(cache), { recursive: true });
  const draft = `${cache}.${process.pid}`;
  writeFileSync(draft, JSON.stringify({ key, answers } satisfies Cache));
  renameSync(draft, cache);
}

export async function answerFor(
  file: string,
  source: string,
): Promise<unknown> {
  const saved = answers[file];
  if (saved?.source === source) return saved.answer;
  const { transform } = await import("./transform.ts");
  const answer = await transform(file, source);
  answers[file] = { source, answer };
  clearTimeout(timer);
  timer = setTimeout(save, 20);
  return answer;
}
