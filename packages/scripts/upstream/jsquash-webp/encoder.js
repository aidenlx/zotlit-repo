import createModule from "./jsquash/packages/webp/codec/enc/webp_enc_simd.js";
import { defaultOptions } from "./jsquash/packages/webp/meta.ts";

export async function encodeLossless(wasmBinary, { data, width, height }) {
  const codec = await createModule({
    wasmBinary,
    noInitialRun: true,
    locateFile: (path) => path,
  });
  return codec.encode(data, width, height, {
    ...defaultOptions,
    lossless: 1,
    method: 0,
    quality: 75,
  });
}
