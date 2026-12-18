/** One change at a time to a valid reply, including a replay of the first block. */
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
    ...[ -1, 1 ].flatMap((delta) =>
      [
        interval(start + delta, end, size),
        interval(start, end + delta, size),
        interval(start, end, size + delta),
        interval(start + delta, end + delta, size),
      ].map((header) => ({ header, from: start, length, valid: false })),
    ),
    ...(start === 0 ? [] : [
      { header: interval(0, length, size), from: 0, length, valid: false },
    ]),
  ];
}
