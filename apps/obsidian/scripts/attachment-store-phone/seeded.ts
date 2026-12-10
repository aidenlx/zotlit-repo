export const PROBE_SIZE = 8 * 1024 * 1024;
export const PROBE_RANGE = 64 * 1024;
export const PROBE_OWNER = {
  attachmentKey: "PRBE2345",
  itemKey: "PRBI2345",
  name: "Probe.pdf",
};

function xorshift(seed: number) {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

export function probeBytes(): Uint8Array<ArrayBuffer> {
  const next = xorshift(0x2545f491);
  const bytes = new Uint8Array(PROBE_SIZE);
  const view = new DataView(bytes.buffer);
  for (let at = 0; at < PROBE_SIZE; at += 4) view.setUint32(at, next(), true);
  return bytes;
}

export function shuffledStarts(): number[] {
  const next = xorshift(0x9e3779b9);
  const starts = Array.from(
    { length: PROBE_SIZE / PROBE_RANGE },
    (_, i) => i * PROBE_RANGE,
  );
  for (let i = starts.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [starts[i], starts[j]] = [starts[j]!, starts[i]!];
  }
  return starts;
}
