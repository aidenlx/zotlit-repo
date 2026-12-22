import { readFileSync, writeFileSync } from "node:fs";

import { cacheFile, writeCacheFile } from "./cache.ts";

const FILE = "answers.json";

type Answers = Record<string, { source: string; answer: unknown }>;

function read(): Answers {
  try {
    return JSON.parse(readFileSync(cacheFile(FILE), "utf8")) as Answers;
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
  writeCacheFile(FILE, (draft) =>
    writeFileSync(draft, JSON.stringify(answers)),
  );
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
