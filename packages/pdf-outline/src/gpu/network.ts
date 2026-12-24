import type { Network } from "#model.ts";

import { KERNELS } from "./kernels.ts";
import type { Kernel } from "./steps.ts";
import {
  MAX_BATCH_LINES,
  networkSteps,
  REGIONS,
  STEP_FIELDS,
} from "./steps.ts";

import { COLUMNS } from "#features.ts";

const VEC4_BYTES = 16;

const batchesOf = (
  windows: readonly Float32Array[],
): (readonly Float32Array[])[] => {
  const batches: Float32Array[][] = [];
  let lines = MAX_BATCH_LINES;
  for (const window of windows) {
    const count = window.length / COLUMNS;
    if (lines + count > MAX_BATCH_LINES) {
      batches.push([]);
      lines = 0;
    }
    batches.at(-1)!.push(window);
    lines += count;
  }
  return batches;
};

export async function startGpuNetwork(net: Uint8Array): Promise<Network> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error("No GPU adapter");
  if (adapter.info.isFallbackAdapter)
    throw new Error("The GPU adapter is software");
  const device = await adapter.requestDevice();
  let failure: string | undefined;
  device.onuncapturederror = ({ error }) => {
    failure = error.message;
  };
  void device.lost.then(({ message }) => {
    failure = message || "The GPU device is lost";
  });
  const checkFailure = (): void => {
    if (failure !== undefined) throw new Error(failure);
  };

  const { STORAGE, UNIFORM, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
  const buffer = (size: number, usage: number): GPUBuffer =>
    device.createBuffer({ size, usage });
  const upload = (
    values: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
    usage: number,
  ): GPUBuffer => {
    const made = buffer(values.byteLength, usage | COPY_DST);
    device.queue.writeBuffer(made, 0, values);
    return made;
  };

  const { constants, steps } = networkSteps(net);
  const stepBytes = device.limits.minUniformBufferOffsetAlignment;
  const fields = new Uint32Array((steps.length * stepBytes) / 4);
  for (const [index, step] of steps.entries())
    fields.set(
      STEP_FIELDS.map((field) => step[field] ?? 0),
      (index * stepBytes) / 4,
    );
  const data = buffer(REGIONS.end * VEC4_BYTES, STORAGE | COPY_SRC | COPY_DST);
  const batch = buffer((MAX_BATCH_LINES + 1) * 8, STORAGE | COPY_DST);
  const download = buffer(MAX_BATCH_LINES * VEC4_BYTES, COPY_DST | MAP_READ);

  const layout = device.createBindGroupLayout({
    entries: [
      { type: "read-only-storage" as const },
      { type: "storage" as const },
      { type: "read-only-storage" as const },
      { type: "uniform" as const, hasDynamicOffset: true },
    ].map((entry, binding) => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: entry,
    })),
  });
  const bindings = device.createBindGroup({
    layout,
    entries: [
      { buffer: upload(constants, STORAGE) },
      { buffer: data },
      { buffer: batch },
      { buffer: upload(fields, UNIFORM), size: STEP_FIELDS.length * 4 },
    ].map((resource, binding) => ({ binding, resource })),
  });
  const module = device.createShaderModule({ code: KERNELS });
  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [layout],
  });
  const pipeline = (entryPoint: Kernel): Promise<GPUComputePipeline> =>
    device.createComputePipelineAsync({
      layout: pipelineLayout,
      compute: { module, entryPoint },
    });
  const [standardize, dense, norm, attend] = await Promise.all([
    pipeline("standardize"),
    pipeline("dense"),
    pipeline("norm"),
    pipeline("attend"),
  ]);
  const pipelines = { standardize, dense, norm, attend };
  checkFailure();

  const input = new Float32Array(MAX_BATCH_LINES * COLUMNS);
  const spans = new Uint32Array((MAX_BATCH_LINES + 1) * 2);

  const runBatch = async (
    windows: readonly Float32Array[],
  ): Promise<Float32Array[]> => {
    let lines = 0;
    for (const window of windows) {
      input.set(window, lines * COLUMNS);
      const end = lines + window.length / COLUMNS;
      for (let line = lines; line < end; line++)
        spans.set([lines, end], (line + 1) * 2);
      lines = end;
    }
    spans[0] = lines;
    device.queue.writeBuffer(data, 0, input, 0, lines * COLUMNS);
    device.queue.writeBuffer(batch, 0, spans, 0, (lines + 1) * 2);

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    for (const [index, { kernel, outWidth = 0 }] of steps.entries()) {
      pass.setPipeline(pipelines[kernel]);
      pass.setBindGroup(0, bindings, [index * stepBytes]);
      switch (kernel) {
        case "standardize":
          pass.dispatchWorkgroups(Math.ceil((lines * COLUMNS) / 4 / 32));
          break;
        case "dense":
          pass.dispatchWorkgroups(
            Math.ceil(outWidth / 8),
            Math.ceil(lines / 8),
          );
          break;
        case "norm":
          pass.dispatchWorkgroups(lines);
          break;
        case "attend":
          pass.dispatchWorkgroups(lines, 4);
          break;
      }
    }
    pass.end();
    const size = lines * VEC4_BYTES;
    encoder.copyBufferToBuffer(
      data,
      REGIONS.result * VEC4_BYTES,
      download,
      0,
      size,
    );
    device.queue.submit([encoder.finish()]);
    await download.mapAsync(GPUMapMode.READ, 0, size);
    const values = new Float32Array(download.getMappedRange(0, size));
    let line = 0;
    const logits = windows.map((window) =>
      Float32Array.from(
        { length: window.length / COLUMNS },
        () => values[line++ * 4]!,
      ),
    );
    download.unmap();
    checkFailure();
    return logits;
  };

  return async (windows) => {
    checkFailure();
    const logits: Float32Array[] = [];
    for (const inBatch of batchesOf(windows))
      logits.push(...(await runBatch(inBatch)));
    return logits;
  };
}
