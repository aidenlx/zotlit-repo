export function encodeLossless(
  wasmBinary: Uint8Array,
  image: { data: Uint8ClampedArray; width: number; height: number },
): Promise<Uint8Array | null>;
