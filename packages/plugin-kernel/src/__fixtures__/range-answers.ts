export function rangeAnswers(start: number, end: number, size: number) {
  const interval = (first: number, stop: number, total: number) =>
    `bytes ${first}-${stop - 1}/${total}`;
  const exact = interval(start, end, size);
  const length = end - start;
  return [
    { header: exact, from: start, length, valid: true },
    { header: "", from: 0, length, valid: false },
    { header: `invalid/${size}`, from: 0, length, valid: false },
    { header: exact, from: start, length: length - 1, valid: false },
    ...[-1, 1].flatMap((delta) =>
      [
        interval(start + delta, end, size),
        interval(start, end + delta, size),
        interval(start, end, size + delta),
        interval(start + delta, end + delta, size),
      ].map((header) => ({ header, from: start, length, valid: false })),
    ),
    ...(start === 0
      ? []
      : [{ header: interval(0, length, size), from: 0, length, valid: false }]),
  ];
}

export const bodyCases = [
  "correct",
  "shifted",
  "truncated",
  "prefix",
  "untagged",
  "replacement",
  "first untagged",
  "both untagged",
] as const;

export function bodyAnswer(
  mode: (typeof bodyCases)[number],
  file: Uint8Array,
  { start, end }: { readonly start: number; readonly end: number },
) {
  const untagged =
    mode === "untagged" ||
    mode === "both untagged" ||
    (mode === "first untagged" && start === 0);
  const replaced =
    mode === "replacement" ||
    mode === "first untagged" ||
    mode === "both untagged";
  const body = file.slice(start, end);
  if (start > 0) {
    if (mode === "prefix") body.set(file.subarray(0, end - start));
    if (mode === "shifted") body.set(file.subarray(start - 1, end - 1));
    if (replaced) body.fill(177);
  }
  return {
    body: start > 0 && mode === "truncated" ? body.slice(1) : body,
    headers: {
      "content-range": `bytes ${start}-${end - 1}/${file.length}`,
      ...(untagged ? {} : { etag: replaced && start > 0 ? '"new"' : '"same"' }),
    },
  };
}
