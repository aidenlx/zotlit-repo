import { STEP_MODES } from "./steps.ts";

import { MAX_LINES } from "#model.ts";

const { gelu, add, geluResidual } = STEP_MODES;

export const KERNELS = `
struct Step {
  src: u32, dst: u32, weights: u32, bias: u32,
  width: u32, outWidth: u32, mode: u32, taps: u32,
}
struct Batch {
  lines: u32,
  windowOfLine: array<vec2u>,
}
@group(0) @binding(0) var<storage, read> constants: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> data: array<vec4f>;
@group(0) @binding(2) var<storage, read> batch: Batch;
@group(0) @binding(3) var<uniform> step: Step;

fn gelu(x: vec4f) -> vec4f {
  let t = vec4f(1) / (1.0 + 0.2316419 * abs(x));
  let tail = t * (0.31938154 + t * (-0.35656378 + t * (1.7814779 + t * (-1.821256 + t * 1.3302745))));
  let p = 0.3989423 * exp(-0.5 * x * x) * tail;
  return x * select(1.0 - p, p, x < vec4f(0));
}

@compute @workgroup_size(32)
fn standardize(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= batch.lines * 31u) { return; }
  let x = clamp(data[step.src + i], vec4f(-50), vec4f(50));
  data[step.dst + i] = clamp((x - constants[i % 31u]) / constants[31u + i % 31u], vec4f(-8), vec4f(8));
}

@compute @workgroup_size(8, 8)
fn dense(@builtin(global_invocation_id) id: vec3u) {
  let row = id.y;
  let col = id.x;
  if (row >= batch.lines || col >= step.outWidth) { return; }
  let window = batch.windowOfLine[row];
  var sum = constants[step.bias + col];
  let start = row - step.taps / 2u;
  for (var tap = 0u; tap < step.taps; tap++) {
    let source = start + tap;
    if (source < window.x || source >= window.y) { continue; }
    let base = step.src + source * step.width;
    var w = step.weights + tap * step.width * 4u * step.outWidth + col;
    for (var i = 0u; i < step.width; i++) {
      let x = data[base + i];
      sum += x.x * constants[w]; w += step.outWidth;
      sum += x.y * constants[w]; w += step.outWidth;
      sum += x.z * constants[w]; w += step.outWidth;
      sum += x.w * constants[w]; w += step.outWidth;
    }
  }
  let dst = step.dst + row * step.outWidth + col;
  switch step.mode {
    case ${gelu}u: { sum = gelu(sum); }
    case ${add}u: { sum += data[dst]; }
    case ${geluResidual}u: { sum = gelu(sum) + data[step.src + row * step.width + col]; }
    default: {}
  }
  data[dst] = sum;
}

var<workgroup> lanes: array<f32, 64>;
var<workgroup> scores: array<f32, ${MAX_LINES}>;

fn reduce(lane: u32, value: f32, maximum: bool, size: u32) -> f32 {
  lanes[lane] = value;
  workgroupBarrier();
  for (var half = size / 2u; half > 0u; half /= 2u) {
    if (lane < half) {
      let a = lanes[lane];
      let b = lanes[lane + half];
      lanes[lane] = select(a + b, max(a, b), maximum);
    }
    workgroupBarrier();
  }
  let result = lanes[0];
  workgroupBarrier();
  return result;
}

@compute @workgroup_size(32)
fn norm(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let at = group.x * 24u + lane;
  var x = vec4f(0);
  if (lane < 24u) { x = data[step.src + at]; }
  let mean = reduce(lane, dot(x, vec4f(1)), false, 32u) / 96.0;
  let centered = select(vec4f(0), x - mean, lane < 24u);
  let variance = reduce(lane, dot(centered, centered), false, 32u) / 96.0;
  if (lane < 24u) {
    var y = centered * inverseSqrt(variance + 1e-5) * constants[step.weights + lane] + constants[step.weights + 24u + lane];
    if (step.mode == ${gelu}u) { y = gelu(y); }
    data[step.dst + at] = y;
  }
}

@compute @workgroup_size(64)
fn attend(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let row = group.x;
  let head = group.y * 6u;
  let window = batch.windowOfLine[row];
  let count = window.y - window.x;
  let query = step.src + row * 72u + head;
  let keys = step.src + window.x * 72u + 24u + head;
  var highest = -1e30;
  for (var j = lane; j < count; j += 64u) {
    var products = vec4f(0);
    for (var t = 0u; t < 6u; t++) {
      products += data[query + t] * data[keys + j * 72u + t];
    }
    let score = dot(products, vec4f(1)) / sqrt(24.0);
    highest = max(highest, score);
    scores[j] = score;
  }
  let top = reduce(lane, highest, true, 64u);
  var sum = 0.0;
  for (var j = lane; j < count; j += 64u) {
    let p = exp(scores[j] - top);
    scores[j] = p;
    sum += p;
  }
  let total = reduce(lane, sum, false, 64u);
  if (lane < 24u) {
    var value = 0.0;
    for (var j = 0u; j < count; j++) {
      value += scores[j] * data[keys + 24u + j * 72u + lane / 4u][lane % 4u];
    }
    lanes[lane] = value / total;
  }
  workgroupBarrier();
  if (lane < 6u) {
    let k = lane * 4u;
    data[step.dst + row * 24u + head + lane] = vec4f(lanes[k], lanes[k + 1u], lanes[k + 2u], lanes[k + 3u]);
  }
}
`;
