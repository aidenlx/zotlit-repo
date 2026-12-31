// Keep exact runs even if the unmatched gaps exhaust the shared LCS budget.
export function align(source: string, target: string) {
  if (source === target) return (at: number) => at;
  const matches = new Int32Array(source.length).fill(-1);
  let budget = 1_000_000;
  function gap(last: number, right: number) {
    let left = a,
      top = b;
    let stop = last,
      bottom = right;
    while (left < stop && top < bottom && source[left] === target[top])
      matches[left++] = top++;
    while (
      left < stop &&
      top < bottom &&
      source[stop - 1] === target[bottom - 1]
    )
      matches[--stop] = --bottom;
    const height = stop - left,
      width = bottom - top;
    if (height === 0 || width === 0 || height * width > budget) return;
    budget -= height * width;
    const stride = width + 1;
    const weight = (i: number, j: number) =>
      2 +
      Number(source[i - 1] === target[j - 1]) +
      Number(source[i + 1] === target[j + 1]);
    const lengths = new Uint32Array(stride * (height + 1));
    for (let i = stop - 1; i >= left; i--)
      for (let j = bottom - 1; j >= top; j--) {
        const cell = (i - left) * stride + j - top;
        lengths[cell] = Math.max(
          lengths[cell + 1]!,
          lengths[cell + stride]!,
          source[i] === target[j]
            ? weight(i, j) + lengths[cell + stride + 1]!
            : 0,
        );
      }
    for (let i = left, j = top; i < stop && j < bottom;) {
      const cell = (i - left) * stride + j - top;
      if (
        source[i] === target[j] &&
        lengths[cell] === weight(i, j) + lengths[cell + stride + 1]!
      )
        matches[i++] = j++;
      else if (lengths[cell + stride]! > lengths[cell + 1]!) i++;
      else j++;
    }
  }
  let a = 0,
    b = 0,
    end = source.length,
    limit = target.length;
  while (a < end && b < limit && source[a] === target[b]) matches[a++] = b++;
  while (a < end && b < limit && source[end - 1] === target[limit - 1])
    matches[--end] = --limit;
  if ((end - a) * (limit - b) > budget) {
    const size = 16;
    const positions = new Map<string, number>();
    for (let j = b; j + size <= limit; j++) {
      const key = target.slice(j, j + size);
      positions.set(key, positions.has(key) ? -1 : j);
    }
    for (let i = a; i + size <= end; i++) {
      const j = positions.get(source.slice(i, i + size));
      if (j === undefined || j < b) continue;
      gap(i, j);
      a = i;
      b = j;
      while (a < end && b < limit && source[a] === target[b])
        matches[a++] = b++;
      i = a - 1;
    }
  }
  gap(end, limit);
  return (at: number) => matches[at] ?? -1;
}
