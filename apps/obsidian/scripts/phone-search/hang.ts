import type { PhoneTransport } from "./transport.ts";

export const HANG_MS = 120_000;
const SHORT_SECONDS = 30;

export interface Silence {
  readonly from: number;
  readonly ms: number;
  readonly phase: string;
}

export const told = ({ from, ms, phase }: Silence) =>
  `no answer for ${Math.round(ms / 1000)} s from ${Temporal.Instant.fromEpochMilliseconds(from).toString()}, in ${phase}`;

const silent = ({
  status,
  stdout,
}: {
  status: number | null;
  stdout: string;
}) => status === 2 && !stdout.includes("TIMEOUT");

export function watched(
  transport: PhoneTransport,
  options: {
    readonly now?: () => number;
    readonly probe: string;
    readonly phase: () => string;
    readonly gap: (silence: Silence) => void;
    readonly hang: (silence: Silence) => Promise<string>;
  },
): PhoneTransport {
  const { now = () => Temporal.Now.instant().epochMilliseconds } = options;
  let since: { readonly at: number; readonly phase: string } | null = null;
  let hung: Error | null = null;
  const evaluate: PhoneTransport["evaluate"] = async (file, seconds) => {
    if (hung) throw hung;
    const startedAt = now();
    const answer = await transport.evaluate(file, seconds);
    if (!silent(answer)) {
      if (since)
        options.gap({
          from: since.at,
          ms: now() - since.at,
          phase: since.phase,
        });
      since = null;
      return answer;
    }
    if (seconds > SHORT_SECONDS) {
      since = { at: now(), phase: options.phase() };
      let probed = answer;
      while (silent(probed))
        probed = await evaluate(options.probe, SHORT_SECONDS);
      return answer;
    }
    since ??= { at: startedAt, phase: options.phase() };
    const ms = now() - since.at;
    if (ms < HANG_MS) return answer;
    const silence = { from: since.at, ms, phase: since.phase };
    const stopped = `The page on the phone gave ${told(silence)}: the pass stops with no relaunch`;
    hung = new Error(stopped);
    hung = new Error(
      `${stopped}. Read ${await options.hang(silence)}, then force-quit Obsidian on the phone before the next pass`,
    );
    throw hung;
  };
  return {
    ...transport,
    evaluate,
    relaunch: async () => {
      if (hung) throw hung;
      await transport.relaunch();
    },
  };
}
