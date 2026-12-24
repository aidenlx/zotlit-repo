import { COLUMNS } from "./features.ts";

/** One call of the network reads at most this many lines. */
export const MAX_LINES = 260;
/** Above this many lines on a page, the trees alone decide. */
const MAX_NETWORK_LINES = 1024;
const WINDOW = 128;
const CONTEXT = 16;

const OUTPUTS = 12;
interface Output {
  readonly index: number;
  readonly threshold: number;
}
const NETWORK: Output = { index: 0, threshold: 0.5 };
const TREES: Output = { index: 11, threshold: 0.15 };

interface Runtime {
  readonly memory: WebAssembly.Memory;
  readonly staging: (length: number) => number;
  readonly init: (netLength: number, treeLength: number) => number;
  readonly input: () => number;
  readonly output: () => number;
  readonly run: (lines: number, treesOnly: boolean) => void;
}

/** Gives a logit for each line of each window. A window holds at most `MAX_LINES` lines of one page. */
export type Network = (
  windows: readonly Float32Array[],
) => readonly Float32Array[] | Promise<readonly Float32Array[]>;

export interface OutlineModel {
  readonly network: Network;
  readonly trees: (lines: Float32Array) => Float32Array;
}

export interface OutlineModelFiles {
  readonly wasm: BufferSource;
  readonly net: Uint8Array;
  readonly tree: Uint8Array;
}

export function loadOutlineModel({
  wasm,
  net,
  tree,
}: OutlineModelFiles): OutlineModel {
  const runtime = new WebAssembly.Instance(new WebAssembly.Module(wasm))
    .exports as Runtime & WebAssembly.Exports;
  const length = net.length + tree.length;
  const staging = runtime.staging(length);
  if (staging === 0)
    throw new RangeError(`An outline model of ${length} bytes is too large`);
  const bytes = new Uint8Array(runtime.memory.buffer, staging, length);
  bytes.set(net);
  bytes.set(tree, net.length);
  const columns = runtime.init(net.length, tree.length);
  if (columns === 0) throw new Error("The outline model cannot be read");
  if (columns !== COLUMNS)
    throw new Error(
      `The outline model reads ${columns} columns, and a line has ${COLUMNS}`,
    );
  const { buffer } = runtime.memory;
  const input = new Float32Array(buffer, runtime.input(), MAX_LINES * COLUMNS);
  const output = new Float32Array(
    buffer,
    runtime.output(),
    MAX_LINES * OUTPUTS,
  );
  const logits = (lines: Float32Array, { index }: Output): Float32Array => {
    const count = lines.length / COLUMNS;
    input.set(lines);
    runtime.run(count, index === TREES.index);
    return Float32Array.from(
      { length: count },
      (_, line) => output[line * OUTPUTS + index]!,
    );
  };
  return {
    network: (windows) => windows.map((lines) => logits(lines, NETWORK)),
    trees: (lines) => logits(lines, TREES),
  };
}

const isHeading = (logit: number, { threshold }: Output): boolean =>
  Math.fround(1 / (1 + Math.exp(-logit))) >= threshold;

function* spansOf(
  count: number,
  size: number,
): Generator<{ readonly start: number; readonly end: number }> {
  for (let start = 0; start < count; start += size)
    yield { start, end: Math.min(start + size, count) };
}

export async function headingLines(
  { network, trees }: OutlineModel,
  featuresByPage: readonly Float32Array[],
): Promise<boolean[][]> {
  const headings: boolean[][] = featuresByPage.map(() => []);
  const windows: {
    page: number;
    lines: Float32Array;
    keepFrom: number;
    keepTo: number;
  }[] = [];
  for (const [page, features] of featuresByPage.entries()) {
    const count = features.length / COLUMNS;
    const linesIn = (from: number, to: number): Float32Array =>
      features.subarray(from * COLUMNS, to * COLUMNS);
    if (count > MAX_NETWORK_LINES) {
      for (const { start, end } of spansOf(count, MAX_LINES))
        for (const logit of trees(linesIn(start, end)))
          headings[page]!.push(isHeading(logit, TREES));
      continue;
    }
    const inWindows = count > MAX_LINES;
    const context = inWindows ? CONTEXT : 0;
    const size = inWindows ? WINDOW : MAX_LINES;
    for (const { start, end } of spansOf(count, size)) {
      const from = Math.max(0, start - context);
      windows.push({
        page,
        lines: linesIn(from, end + context),
        keepFrom: start - from,
        keepTo: end - from,
      });
    }
  }
  if (windows.length === 0) return headings;
  const logits = await network(windows.map(({ lines }) => lines));
  for (const [index, { page, keepFrom, keepTo }] of windows.entries())
    for (const logit of logits[index]!.subarray(keepFrom, keepTo))
      headings[page]!.push(isHeading(logit, NETWORK));
  return headings;
}
