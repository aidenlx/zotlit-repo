import { COLUMNS } from "./features.ts";

/** One call of the network reads at most this many lines. */
const MAX_LINES = 260;
/** Above this many lines on a page, the trees alone decide. */
const MAX_NETWORK_LINES = 1024;
const WINDOW = 128;
const CONTEXT = 16;

const OUTPUTS = 12;
const NETWORK = { output: 0, threshold: 0.5 };
const TREES = { output: 11, threshold: 0.15 };

interface Runtime {
  readonly memory: WebAssembly.Memory;
  readonly staging: (length: number) => number;
  readonly init: (netLength: number, treeLength: number) => number;
  readonly input: () => number;
  readonly output: () => number;
  readonly run: (lines: number, treesOnly: boolean) => void;
}

export interface OutlineModel {
  /** Gives `OUTPUTS` scores for each line, valid until the next call. */
  readonly run: (features: Float32Array, treesOnly: boolean) => Float32Array;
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
  return {
    run: (features, treesOnly) => {
      input.set(features);
      runtime.run(features.length / COLUMNS, treesOnly);
      return output;
    },
  };
}

const probability = (logit: number): number =>
  Math.fround(1 / (1 + Math.exp(-logit)));

/** Whether each line of a page is a heading. One step is one call of the model. */
export function* headingLines(
  model: OutlineModel,
  features: Float32Array,
): Generator<void, boolean[]> {
  const count = features.length / COLUMNS;
  const treesOnly = count > MAX_NETWORK_LINES;
  const { output, threshold } = treesOnly ? TREES : NETWORK;
  const inWindows = !treesOnly && count > MAX_LINES;
  const size = inWindows ? WINDOW : MAX_LINES;
  const context = inWindows ? CONTEXT : 0;
  const headings: boolean[] = [];
  for (let start = 0; start < count; start += size) {
    const end = Math.min(start + size, count);
    const from = Math.max(0, start - context);
    const scores = model.run(
      features.subarray(from * COLUMNS, (end + context) * COLUMNS),
      treesOnly,
    );
    for (let line = start - from; line < end - from; line++)
      headings.push(probability(scores[line * OUTPUTS + output]!) >= threshold);
    yield;
  }
  return headings;
}
