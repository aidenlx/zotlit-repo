export const WAVE_SIZE = 200;

export function* waves<T>(
  rows: readonly T[],
  size = WAVE_SIZE,
): Generator<readonly T[]> {
  for (let start = 0; start < rows.length; start += size)
    yield rows.slice(start, start + size);
}
