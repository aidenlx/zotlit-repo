import { COLUMNS } from "#features.ts";

export const MAX_BATCH_LINES = 4096;

const HIDDEN = 96;
const LAYOUT_CLASSES = 10;
const HEADER_BYTES = 8;

const vec4sFor = (valuesOfLine: number): number =>
  (valuesOfLine / 4) * MAX_BATCH_LINES;

const input = 0;
const lines = input + vec4sFor(COLUMNS);
const layerInput = lines + vec4sFor(HIDDEN);
const expanded = layerInput + vec4sFor(2 * HIDDEN);
const result = expanded + vec4sFor(3 * HIDDEN);
export const REGIONS = {
  input,
  lines,
  layerInput,
  expanded,
  result,
  end: result + MAX_BATCH_LINES,
};

export const STEP_MODES = { plain: 0, gelu: 1, add: 2, geluResidual: 3 };

export type Kernel = "standardize" | "dense" | "norm" | "attend";

export interface Step {
  readonly kernel: Kernel;
  readonly src: number;
  readonly dst: number;
  readonly weights?: number;
  readonly bias?: number;
  readonly width?: number;
  readonly outWidth?: number;
  readonly mode?: number;
  readonly taps?: number;
}

export const STEP_FIELDS = [
  "src",
  "dst",
  "weights",
  "bias",
  "width",
  "outWidth",
  "mode",
  "taps",
] as const satisfies readonly (keyof Step)[];

type Route = readonly [src: number, dst: number];

interface Matrix {
  readonly weights: Float32Array;
  readonly bias: readonly number[];
  readonly inputs: number;
  readonly outputs: number;
  readonly taps: number;
}

export function networkSteps(net: Uint8Array): {
  readonly constants: Float32Array<ArrayBuffer>;
  readonly steps: readonly Step[];
} {
  const view = new DataView(net.buffer, net.byteOffset, net.byteLength);
  let at = HEADER_BYTES;
  const float = (): number => view.getFloat32((at += 4) - 4, true);
  const half = (): number => view.getFloat16((at += 2) - 2, true);
  const list = (length: number, read: () => number): number[] =>
    Array.from({ length }, read);

  const constants = list(2 * COLUMNS, float);
  const steps: Step[] = [];
  const keep = (values: Iterable<number>): number => {
    const offset = constants.length / 4;
    for (const value of values) constants.push(value);
    return offset;
  };
  const matrix = (inputs: number, outputs: number, taps = 1): Matrix => {
    const scales = list(outputs, float);
    const weights = new Float32Array(inputs * outputs * taps);
    for (const [output, scale] of scales.entries())
      for (let input = 0; input < inputs; input++)
        for (let tap = 0; tap < taps; tap++)
          weights[(tap * inputs + input) * outputs + output] =
            view.getInt8(at++) * scale;
    return { weights, bias: list(outputs, half), inputs, outputs, taps };
  };
  const { plain, gelu, add, geluResidual } = STEP_MODES;
  const dense = (
    [src, dst]: Route,
    { weights, bias, inputs, outputs, taps }: Matrix,
    mode = plain,
  ): void => {
    steps.push({
      kernel: "dense",
      src,
      dst,
      weights: keep(weights),
      bias: keep(bias),
      width: inputs / 4,
      outWidth: outputs / 4,
      mode,
      taps,
    });
  };
  const norm = ([src, dst]: Route, weights: number, mode = plain): void => {
    steps.push({ kernel: "norm", src, dst, weights, mode });
  };
  const normWeights = (): number => keep(list(2 * HIDDEN, half));

  steps.push({ kernel: "standardize", src: input, dst: layerInput });
  dense([layerInput, lines], matrix(COLUMNS, HIDDEN));
  norm([lines, lines], normWeights(), gelu);
  for (let layer = 0; layer < 2; layer++) {
    dense([lines, layerInput], matrix(HIDDEN, HIDDEN, 5), geluResidual);
    norm([layerInput, lines], normWeights());
  }
  for (let layer = 0; layer < 3; layer++) {
    const attention = matrix(HIDDEN, 3 * HIDDEN);
    const projection = matrix(HIDDEN, HIDDEN);
    const up = matrix(HIDDEN, 2 * HIDDEN);
    const down = matrix(2 * HIDDEN, HIDDEN);
    norm([lines, layerInput], normWeights());
    dense([layerInput, expanded], attention);
    steps.push({ kernel: "attend", src: expanded, dst: layerInput });
    dense([layerInput, lines], projection, add);
    norm([lines, layerInput], normWeights());
    dense([layerInput, expanded], up, gelu);
    dense([expanded, lines], down, add);
  }
  norm([lines, layerInput], normWeights());
  const heading = matrix(HIDDEN, 1);
  matrix(HIDDEN, LAYOUT_CLASSES);
  if (at !== net.byteLength)
    throw new RangeError(`The network has ${net.byteLength - at} bytes more`);
  dense([layerInput, result], padOutputsToVec4(heading));
  return { constants: Float32Array.from(constants), steps };
}

const padOutputsToVec4 = ({ weights, bias, ...matrix }: Matrix): Matrix => ({
  ...matrix,
  weights: Float32Array.from({ length: weights.length * 4 }, (_, index) =>
    index % 4 === 0 ? weights[index / 4]! : 0,
  ),
  bias: [...bias, 0, 0, 0],
  outputs: 4,
});
