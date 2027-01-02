import { setTimeout as delay } from "node:timers/promises";

import type { Box, Point, Span, StrokePair } from "./gestures.ts";
import {
  centerOf,
  checkPoints,
  pinchSpan,
  strokePlan,
  strokePoints,
} from "./gestures.ts";
import { epochMs, memorySamples, newProcesses } from "./memory.ts";
import type { GestureMode, Opened, PageProbe } from "./page-probe.ts";
import type { ScenarioName } from "./plan.ts";
import { PAPERS } from "./plan.ts";
import type {
  AuditRecording,
  PinchRecording,
  Samples,
  ScrollRecording,
} from "./recording.ts";
import {
  auditSamples,
  collect,
  pinchSamples,
  scrollSamples,
} from "./recording.ts";
import type { Stage } from "./stage.ts";

export interface Measured {
  readonly samples: Samples;
  readonly gestures: number;
  readonly lost: number;
  readonly raw: readonly unknown[];
}

export interface Ground extends StrokePair {
  readonly stage: Stage;
  readonly hz: number;
  /** Waits up to a limit until the device is as fast as at the start. */
  cool(): Promise<void>;
}

type Way = readonly [suffix: "Out" | "In", span: Span];
type Gesture = readonly [string, Record<string, number> | null];

const PINCH_CYCLES = 7;
const AUDIT_CYCLES = 5;
const SCROLL_RUNS = 8;
const SCROLL_STROKES = 10;
const TAKEOVERS = 6;
const OPENS = 7;
const OPEN_PAGES_ON = 7;
const MEMORY_CYCLES = 10;
const SETTLE_MS = 5000;
const REST_MS = 60_000;
const KEEP_MS = 2000;

export const probe = <T>(
  stage: Pick<Stage, "eval">,
  member: keyof PageProbe,
  ...args: readonly (string | number | readonly Point[])[]
): Promise<T> =>
  stage.eval<T>(
    `globalThis.__readerBench.${member}(${args.map((arg) => JSON.stringify(arg)).join(", ")})`,
  );

const inOneCall = <T>(stage: Stage, body: string) =>
  stage.eval<T>(
    `(async () => { const bench = globalThis.__readerBench; ${body} })()`,
  );

function result(
  gestures: readonly Gesture[],
  raw: readonly unknown[],
): Measured {
  const kept = gestures.flatMap(([suffix, values]) =>
    values ? [[suffix, values] as const] : [],
  );
  return {
    samples: collect(kept),
    gestures: gestures.length,
    lost: gestures.length - kept.length,
    raw,
  };
}

async function openPaper({ stage, cell }: Ground): Promise<{
  readonly at: Point;
  readonly box: Box;
  readonly ways: readonly [Way, Way];
}> {
  const { file, at: page } = PAPERS[cell.paper];
  const opened = await probe<Opened>(stage, "open", file);
  await probe(stage, "goTo", page);
  if (cell.marks > 0) await probe(stage, "marks", page, cell.marks);
  const box = stage.touchable(opened);
  const { near, far } = pinchSpan(box);
  return {
    at: centerOf(box),
    box,
    ways: [
      ["Out", [near, far]],
      ["In", [far, near]],
    ],
  };
}

async function pinches<T extends PinchRecording | AuditRecording>(
  { stage, cell }: Ground,
  { at, ways }: { at: Point; ways: readonly Way[] },
  { mode, cycles }: { mode: Exclude<GestureMode, "scroll">; cycles: number },
): Promise<(readonly [Way[0], T])[]> {
  const page = PAPERS[cell.paper].at;
  const recorded: (readonly [Way[0], T])[] = [];
  for (let cycle = 0; cycle < cycles; cycle++)
    for (const [suffix, span] of ways) {
      await inOneCall(
        stage,
        `${suffix === "Out" ? `await bench.goTo(${page});` : ""} bench.start("${mode}"); return true;`,
      );
      await stage.pinch(at, span);
      recorded.push([
        suffix,
        await inOneCall<T>(
          stage,
          `await bench.drawn(); return bench.${mode}();`,
        ),
      ]);
    }
  return recorded;
}

const WARM_UP = 1;

async function pinch(ground: Ground): Promise<Measured> {
  const place = await openPaper(ground);
  const timed = await pinches<PinchRecording>(ground, place, {
    mode: "pinch",
    cycles: WARM_UP + PINCH_CYCLES,
  });
  const audits = await pinches<AuditRecording>(ground, place, {
    mode: "audit",
    cycles: AUDIT_CYCLES,
  });
  return result(
    [
      ...timed
        .slice(WARM_UP * place.ways.length)
        .map(([suffix, recording]): Gesture => [
          suffix,
          pinchSamples(recording, ground.hz),
        ]),
      ...audits.map(([suffix, recording]): Gesture => [
        suffix,
        auditSamples(recording),
      ]),
    ],
    [timed, audits],
  );
}

async function scroll(ground: Ground): Promise<Measured> {
  const { stage, cell } = ground;
  const { box } = await openPaper(ground);
  const stroke = strokePlan(box, ground, stage.wheelTurns);
  const points =
    stage.wheelTurns === undefined ? strokePoints(stroke, 1) : [stroke.at];
  await checkPoints(points, (each) => probe(stage, "coversAt", each));
  const from = cell.paper === "long" ? PAPERS.long.at : 2;
  const recorded: (readonly [string, ScrollRecording])[] = [];
  for (let run = 0; run < WARM_UP + SCROLL_RUNS; run++) {
    await probe(stage, "goTo", from);
    await ground.cool();
    for (const [suffix, way] of [
      ["Down", 1],
      ["Up", -1],
    ] as const) {
      await inOneCall(stage, `bench.start("scroll"); return true;`);
      const strokes = stage.strokes[way];
      for (let left = SCROLL_STROKES; left > 0; left -= strokes) {
        if (
          way === -1 &&
          (await inOneCall<number>(stage, "return bench.top();")) <
            stroke.stopPx
        )
          break;
        await stage.flick(stroke, {
          strokes: Math.min(strokes, left),
          way,
        });
      }
      recorded.push([
        suffix,
        await inOneCall<ScrollRecording>(
          stage,
          "await bench.still(); return bench.scroll();",
        ),
      ]);
    }
  }
  return result(
    recorded
      .slice(2 * WARM_UP)
      .map(([suffix, recording]) => [suffix, scrollSamples(recording)]),
    recorded,
  );
}

async function takeover(ground: Ground): Promise<Measured> {
  const { stage, cell } = ground;
  const { at, box } = await openPaper(ground);
  if (!stage.flickThenPinch) return result([], []);
  const stroke = strokePlan(box, ground);
  const recorded: PinchRecording[] = [];
  for (let run = 0; run < TAKEOVERS; run++) {
    await inOneCall(
      stage,
      `await bench.goTo(${PAPERS[cell.paper].at}); bench.start("pinch"); return true;`,
    );
    await stage.flickThenPinch(stroke, at, pinchSpan(box));
    recorded.push(
      await inOneCall<PinchRecording>(
        stage,
        "await bench.still(); return bench.pinch();",
      ),
    );
  }
  const worked = recorded.filter(({ steps }) => steps.length > 0).length;
  return {
    samples: { takeover: [(100 * worked) / TAKEOVERS] },
    gestures: TAKEOVERS,
    lost: recorded.filter(({ fingers }) => fingers.length === 0).length,
    raw: recorded,
  };
}

async function open(ground: Ground): Promise<Measured> {
  const { stage, cell } = ground;
  const { file, at } = PAPERS[cell.paper];
  await openPaper(ground);
  await ground.cool();
  const page = at + OPEN_PAGES_ON;
  const recorded: Opened[] = [];
  for (let run = 0; run < WARM_UP + OPENS; run++) {
    await probe(stage, "goTo", page);
    await delay(KEEP_MS);
    await inOneCall(stage, "bench.close(); return true;");
    recorded.push(await probe<Opened>(stage, "open", file));
  }
  return result(
    recorded
      .slice(WARM_UP)
      .map((opened) => [
        "",
        opened.page === page ? { openMs: opened.ms } : null,
      ]),
    recorded,
  );
}

async function memory(ground: Ground): Promise<Measured> {
  const { stage } = ground;
  if (!stage.watchMemory) return result([], []);
  const from = epochMs();
  using monitor = await stage.watchMemory();
  const place = await openPaper(ground);
  await delay(SETTLE_MS);
  const canvasOpen = await probe<number>(stage, "canvasMegabytes");
  const open = epochMs();
  const recorded = await pinches<PinchRecording>(ground, place, {
    mode: "pinch",
    cycles: WARM_UP + MEMORY_CYCLES,
  });
  const zoomed = epochMs();
  const canvasZoomed = await probe<number>(stage, "canvasMegabytes");
  await delay(REST_MS);
  const values = {
    ...memorySamples(
      monitor.samples,
      { Open: open, Zoomed: zoomed, Rested: epochMs() },
      from,
    ),
    canvasOpen,
    canvasZoomed,
    ...(stage.hasGpuProcess && { gpuRestarts: newProcesses(monitor.samples) }),
  };
  return {
    ...result(
      recorded.map(([, recording]) => [
        "",
        recording.steps.length > 0 ? {} : null,
      ]),
      [recorded, monitor.samples],
    ),
    samples: collect([["", values]]),
  };
}

export const RUN: Record<ScenarioName, (ground: Ground) => Promise<Measured>> =
  { pinch, takeover, scroll, open, memory };
