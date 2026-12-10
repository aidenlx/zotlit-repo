import { regex } from "@zotlit/config/regex";

import type { FootprintSample } from "./report.ts";
import type { EvalAnswer } from "./transport.ts";

export const EXIT = { error: 1, noAnswer: 2, reloaded: 3 } as const;

export interface RendererSample {
  readonly pid: number;
  readonly pssKiB: number;
  readonly swapPssKiB: number;
  readonly rssKiB: number;
  readonly hwmKiB: number | null;
}

const PID = regex("^== (\\d+)$");
const TOTALS = regex(
  "TOTAL PSS:\\s+(\\d+)\\s+TOTAL RSS:\\s+(\\d+)\\s+TOTAL SWAP PSS:\\s+(\\d+)",
);
const HWM = regex("^VmHWM:\\s+(\\d+) kB$");

export function parseRendererTick(text: string): RendererSample[] {
  const samples: RendererSample[] = [];
  let pid: number | null = null;
  let totals: Omit<RendererSample, "pid" | "hwmKiB"> | null = null;
  let hwmKiB: number | null = null;
  const flush = () => {
    if (pid !== null && totals !== null)
      samples.push({ pid, ...totals, hwmKiB });
  };
  for (const line of text.split("\n").map((part) => part.trim())) {
    const started = PID.exec(line);
    if (started) {
      flush();
      pid = Number(started[1]);
      totals = null;
      hwmKiB = null;
      continue;
    }
    const total = TOTALS.exec(line);
    if (total)
      totals = {
        pssKiB: Number(total[1]),
        rssKiB: Number(total[2]),
        swapPssKiB: Number(total[3]),
      };
    const hwm = HWM.exec(line);
    if (hwm) hwmKiB = Number(hwm[1]);
  }
  flush();
  return samples;
}

export function parseRendererLog(text: string): FootprintSample[] {
  return text.split("\n").flatMap((line) => {
    const space = line.indexOf(" ");
    if (space < 0) return [];
    try {
      const sample = JSON.parse(
        line.slice(space + 1),
      ) as Partial<RendererSample>;
      return typeof sample.pid === "number" &&
        typeof sample.pssKiB === "number" &&
        typeof sample.swapPssKiB === "number"
        ? [
            {
              at: Number(line.slice(0, space)) * 1000,
              pid: sample.pid,
              bytes: (sample.pssKiB + sample.swapPssKiB) * 1024,
            },
          ]
        : [];
    } catch {
      return [];
    }
  });
}

export interface ProbeState {
  readonly probe: {
    readonly done?: boolean;
    readonly value?: string;
    readonly error?: string;
  } | null;
  readonly origin: number;
}

export function probeAnswer(
  state: ProbeState,
  origin: number,
): EvalAnswer | null {
  if (Math.abs(state.origin - origin) > 1000 || state.probe === null)
    return {
      status: EXIT.reloaded,
      stdout: "PAGE RELOADED: the page that ran the expression is gone",
    };
  if (!state.probe.done) return null;
  return state.probe.value !== undefined
    ? { status: 0, stdout: state.probe.value }
    : { status: EXIT.error, stdout: `ERROR ${state.probe.error ?? ""}` };
}

export const startExpression = (source: string): string =>
  `globalThis.__probe = {done:false}; (async () => { try { const v = await (${source}); globalThis.__probe = {done:true, value: typeof v === 'string' ? v : JSON.stringify(v)}; } catch (e) { globalThis.__probe = {done:true, error: String(e && e.stack || e)}; } })(); 'started'`;

export const POLL_PROBE =
  "JSON.stringify({probe: globalThis.__probe ?? null, origin: performance.timeOrigin})";
