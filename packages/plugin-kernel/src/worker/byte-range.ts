interface HalfOpenInterval {
  readonly start: number;
  readonly end: number;
}

export function insideFile(
  { start, end }: HalfOpenInterval,
  size: number,
): boolean {
  return (
    Number.isSafeInteger(size) &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    start < end &&
    end <= size
  );
}

export function exactRange(
  range: HalfOpenInterval,
  size: number,
  count: number,
): boolean {
  return insideFile(range, size) && count === range.end - range.start;
}

export const rangePolicies = {
  // On Android, Capacitor can send bytes past the range in its last chunk.
  vault: { whole: false, clamp: false, surplus: "cancel" },
  cloud: { whole: false, clamp: true, surplus: "reject" },
  webdav: { whole: true, clamp: false, surplus: "reject" },
  prop: { whole: false, clamp: true, surplus: "reject" },
} as const;

interface Answer {
  readonly status: number;
  readonly contentRange: string | null | undefined;
  readonly contentLength: string | null | undefined;
}

export function rangeHeaders({
  status,
  headers,
}: {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}): Answer {
  return {
    status,
    contentRange: headers["content-range"],
    contentLength: headers["content-length"],
  };
}

export interface RangeBody {
  readonly length: number;
  readonly accepts: (count: number) => boolean;
  readonly take: (filled: number, chunk: number) => number | null;
}

export function rangeRequest(
  transport: keyof typeof rangePolicies,
  range: HalfOpenInterval,
  knownSize: number | null,
) {
  const policy = rangePolicies[transport];
  const { start, end } = range;
  return {
    header: `bytes=${start}-${end - 1}`,
    check: ({ status, contentRange, contentLength }: Answer) => {
      const whole = status === 200 && policy.whole && knownSize !== null;
      const told = contentRange?.trim();
      const total = whole ? knownSize : Number(told?.split("/").at(-1));
      const stop = policy.clamp ? Math.min(end, total) : end;
      if (!insideFile({ start, end: stop }, total)) return "failed";
      if (whole) {
        if (told !== undefined) return "failed";
      } else if (
        status !== 206 ||
        told !== `bytes ${start}-${stop - 1}/${total}`
      )
        return "failed";
      if (knownSize !== null && total !== knownSize) return "changed";
      const length = whole ? total : stop - start;
      const cancelRest = policy.surplus === "cancel";
      const rest = cancelRest && contentLength === String(total - start);
      if (contentLength != null && contentLength !== String(length) && !rest)
        return "failed";

      const accepts = (count: number) =>
        count === length || (cancelRest && count > length);
      return {
        whole,
        total,
        length,
        accepts,
        take: (filled: number, chunk: number) => {
          if (filled + chunk < length) return chunk;
          return accepts(filled + chunk) ? length - filled : null;
        },
      };
    },
  };
}
