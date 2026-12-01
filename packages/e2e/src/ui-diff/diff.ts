import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import type { CaptureMeta } from "./capture.ts";
import { expectedScenes, OK, readMeta } from "./capture.ts";
import { DIRS, EXIT } from "./paths.ts";
import { decodePng, diffImages, encodePng } from "./png.ts";

export const DIFF_DEFAULTS = { max: 3, px: 8, floor: 50 } as const;

export interface DiffOptions {
  scene?: string;
  all: boolean;
  geometry: boolean;
  max: number;
  px: number;
  floor: number;
  force: boolean;
}

interface El {
  key: string;
  loose: string;
  style: number;
  text: string;
  rect: number[];
  attrs: Record<string, string>;
}

interface SceneDump {
  app?: { body: string; activeLeaf: string };
  props: string[];
  styles: string[][];
  roots: { label: string; elements: El[] }[];
}

export interface DiffResult {
  lines: string[];
  exitCode: number;
  report: string;
}

const SEP = "~~";

const readJson = async <T>(path: string) =>
  JSON.parse(await readFile(path, "utf8")) as T;

function short(key: string): string {
  const parts = key.split(" > ");
  if (parts.length <= 6) return key;
  return `${parts[0]} > ... > ${parts.slice(-4).join(" > ")}`;
}

function label(e: El): string {
  if (e.text) return `${short(e.key)}  "${e.text}"`;
  const aria = e.attrs["aria-label"];
  return aria ? `${short(e.key)}  [${aria}]` : short(e.key);
}

function describe(name: string, meta: CaptureMeta): string {
  const { bundle } = meta;
  return `${name}  bundle ${bundle.label} @ ${bundle.head.slice(0, 9)}${bundle.dirty ? "+dirty" : ""} from ${bundle.worktree}  captured ${meta.capturedAt}`;
}

function comparability(a: CaptureMeta, b: CaptureMeta): string[] {
  const checks: [string, (m: CaptureMeta) => string][] = [
    ["Obsidian version", (m) => m.obsidian],
    ["window", (m) => JSON.stringify(m.window)],
    ["language", (m) => String(m.language)],
    ["clock", (m) => m.clock],
    ["Fixture database", (m) => m.fixture.sqliteSha256],
    ["Fixture cases", (m) => `${m.fixture.scopeCase}/${m.fixture.vaultCase}`],
  ];
  return checks
    .filter(([, get]) => get(a) !== get(b))
    .map(([name, get]) => `${name}: ${get(a)} vs ${get(b)}`);
}

interface Pairing {
  pairs: [El, El, boolean][];
  removed: El[];
  added: El[];
}

function pair(ea: El[], eb: El[]): Pairing {
  const byKey = new Map(eb.map((e) => [e.key, e]));
  const used = new Set<string>();
  const unmatched: El[] = [];
  const pairs: [El, El, boolean][] = [];
  for (const a of ea) {
    const b = byKey.get(a.key);
    if (b) {
      pairs.push([a, b, false]);
      used.add(b.key);
    } else unmatched.push(a);
  }
  const byLoose = new Map<string, El[]>();
  for (const b of eb.filter((e) => !used.has(e.key))) {
    const list = byLoose.get(b.loose) ?? [];
    list.push(b);
    byLoose.set(b.loose, list);
  }
  const removed: El[] = [];
  for (const a of unmatched) {
    const b = byLoose.get(a.loose)?.shift();
    if (b) {
      pairs.push([a, b, true]);
      used.add(b.key);
    } else removed.push(a);
  }
  return { pairs, removed, added: eb.filter((e) => !used.has(e.key)) };
}

interface SceneReport {
  lines: string[];
  differs: boolean;
  styled: number;
  added: number;
  removed: number;
  pixels: number;
}

async function compareScene(
  scene: string,
  dirs: { a: string; b: string; out: string },
  o: DiffOptions,
): Promise<SceneReport> {
  const da = await readJson<SceneDump>(join(dirs.a, `${scene}.json`));
  const db = await readJson<SceneDump>(join(dirs.b, `${scene}.json`));
  const lines: string[] = [];
  let differs = false;
  let pixels = 0;
  let pxLine: string;
  try {
    const d = diffImages(
      decodePng(await readFile(join(dirs.a, `${scene}.png`))),
      decodePng(await readFile(join(dirs.b, `${scene}.png`))),
      o.px,
    );
    if (d === "size") {
      pxLine = "pixels: image sizes differ";
      differs = true;
    } else {
      pxLine = `pixels: ${d.differing} of ${d.total} differ (${((d.differing / d.total) * 100).toFixed(3)}%)${d.box ? `, box x ${d.box[0]}-${d.box[2]} y ${d.box[1]}-${d.box[3]}` : ""}`;
      if (d.differing > o.floor) {
        differs = true;
        pixels = d.differing;
        await writeFile(join(dirs.out, `${scene}.png`), encodePng(d.mask));
      } else if (d.differing > 0) pxLine += "  (noise floor, ignored)";
    }
  } catch (error) {
    pxLine = `pixels: could not compare (${(error as Error).message})`;
  }
  const ra = new Map(da.roots.map((r) => [r.label, r.elements]));
  const rb = new Map(db.roots.map((r) => [r.label, r.elements]));
  const groups = new Map<
    string,
    { prop: string; from: string; to: string; els: El[] }
  >();
  const perEl: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const loose: string[] = [];
  const texts: string[] = [];
  const attrs: string[] = [];
  const boxes: string[] = [];
  let styled = 0;
  for (const root of new Set([...ra.keys(), ...rb.keys()])) {
    const ea = ra.get(root);
    const eb = rb.get(root);
    if (!ea || !eb) {
      const side = ea ? removed : added;
      side.push(`ROOT ${root} (${(ea ?? eb)!.length} elements)`);
      continue;
    }
    const matched = pair(ea, eb);
    removed.push(...matched.removed.map(label));
    added.push(...matched.added.map(label));
    for (const [a, b, wasLoose] of matched.pairs) {
      if (wasLoose) loose.push(`${label(a)}  =>  ${short(b.key)}`);
      if (a.text !== b.text)
        texts.push(`${label(a)}  text "${a.text}" -> "${b.text}"`);
      const names = new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)]);
      const changed = [...names].filter((k) => a.attrs[k] !== b.attrs[k]);
      if (changed.length > 0)
        attrs.push(
          `${label(a)}  ${changed.map((k) => `${k}: ${a.attrs[k] ?? "(none)"} -> ${b.attrs[k] ?? "(none)"}`).join("; ")}`,
        );
      if (a.rect.join() !== b.rect.join())
        boxes.push(
          `${label(a)}  box ${a.rect.join(",")} -> ${b.rect.join(",")}`,
        );
      if (a.style === b.style) continue;
      const sa = da.styles[a.style]!;
      const sb = db.styles[b.style]!;
      const changes: string[] = [];
      da.props.forEach((prop, i) => {
        if (sa[i] === sb[i]) return;
        changes.push(`${prop}: ${sa[i]} -> ${sb[i]}`);
        const key = [prop, sa[i], sb[i]].join(SEP);
        const group = groups.get(key) ?? {
          prop,
          from: sa[i]!,
          to: sb[i]!,
          els: [],
        };
        group.els.push(a);
        groups.set(key, group);
      });
      if (changes.length > 0) {
        styled++;
        perEl.push(`${label(a)}\n        ${changes.join("\n        ")}`);
      }
    }
  }
  if (
    styled !== 0 ||
    added.length > 0 ||
    removed.length > 0 ||
    texts.length > 0 ||
    attrs.length > 0 ||
    loose.length > 0 ||
    boxes.length > 0
  )
    differs = true;
  lines.push(`  ${pxLine}`);
  if (da.app && db.app) {
    if (da.app.body !== db.app.body) {
      differs = true;
      lines.push(
        `  window state (body classes): ${da.app.body}  ->  ${db.app.body}`,
      );
    }
    if (da.app.activeLeaf !== db.app.activeLeaf) {
      differs = true;
      lines.push(`  active view: ${da.app.activeLeaf} -> ${db.app.activeLeaf}`);
    }
  }
  if (styled !== 0) {
    lines.push(
      `  computed styles: ${styled} elements differ, ${groups.size} distinct changes`,
    );
    if (o.all) for (const l of perEl) lines.push(`    ${l}`);
    else
      for (const g of [...groups.values()].sort(
        (x, y) => y.els.length - x.els.length,
      )) {
        lines.push(`    ${g.prop}: ${g.from} -> ${g.to}   x${g.els.length}`);
        for (const e of g.els.slice(0, o.max))
          lines.push(`        ${label(e)}`);
        if (g.els.length > o.max)
          lines.push(`        ... ${g.els.length - o.max} more`);
      }
  }
  const section = (title: string, items: string[]) => {
    if (items.length === 0) return;
    const limit = o.all ? items.length : o.max * 3;
    lines.push(`  ${title}: ${items.length}`);
    for (const item of items.slice(0, limit)) lines.push(`    ${item}`);
    if (items.length > limit)
      lines.push(`    ... ${items.length - limit} more (--all)`);
  };
  section("only in B (added)", added);
  section("only in A (removed)", removed);
  section("matched by position only (attributes changed)", loose);
  section("text changed", texts);
  section("attributes changed", attrs);
  if (boxes.length > 0) {
    lines.push(
      `  layout boxes changed: ${boxes.length} elements${o.geometry ? "" : " (--geometry lists them)"}`,
    );
    if (o.geometry)
      for (const g of boxes.slice(0, o.all ? boxes.length : 40))
        lines.push(`    ${g}`);
  }
  return {
    lines,
    differs,
    styled,
    added: added.length,
    removed: removed.length,
    pixels,
  };
}

const sceneKeys = async (dir: string) =>
  (await readdir(dir))
    .filter((f) => f.endsWith(".json") && f !== "meta.json")
    .map((f) => f.slice(0, -5));

export async function diffCaptures(
  a: string,
  b: string,
  o: DiffOptions,
): Promise<DiffResult> {
  const lines: string[] = [];
  const say = (line = "") => lines.push(line);
  const metaA = await readMeta(a);
  const metaB = await readMeta(b);
  const out = join(DIRS.diffs, `${basename(a)}__${basename(b)}`);
  await mkdir(out, { recursive: true });
  const report = join(out, "report.txt");
  const finish = async (exitCode: number): Promise<DiffResult> => {
    await writeFile(report, lines.join("\n"));
    return { lines, exitCode, report };
  };
  if (!metaA || !metaB) {
    say(
      `NOT COMPARABLE: ${metaA ? b : a} holds no meta.json; capture it first`,
    );
    return finish(EXIT.incomparable);
  }
  say(`A: ${describe(a, metaA)}`);
  say(`B: ${describe(b, metaB)}`);
  const problems = comparability(metaA, metaB);
  const inScope = (key: string) => !o.scene || key.startsWith(o.scene);
  const failed = [metaA, metaB].flatMap((meta, i) =>
    Object.entries(meta.scenes)
      .filter(([key, state]) => state !== OK && inScope(key))
      .map(([key, state]) => `${i !== 0 ? "B" : "A"} ${key} ${state}`),
  );
  const ka = new Set(await sceneKeys(a));
  const kb = new Set(await sceneKeys(b));
  const missing = expectedScenes().filter(
    (key) => inScope(key) && !(ka.has(key) && kb.has(key)),
  );
  if (failed.length > 0)
    problems.push(`scenes not captured: ${failed.join("; ")}`);
  else if (missing.length > 0)
    problems.push(`scenes missing on a side: ${missing.join(", ")}`);
  if (problems.length > 0) {
    say(`NOT COMPARABLE: ${problems.join("; ")}`);
    if (!o.force) return finish(EXIT.incomparable);
  }
  const all = [...new Set([...ka, ...kb])].filter(inScope).sort();
  let compared = 0;
  let differing = 0;
  let styled = 0;
  let added = 0;
  let removed = 0;
  let pixels = 0;
  for (const scene of all) {
    if (!ka.has(scene) || !kb.has(scene)) {
      say(`\n== ${scene}\n  only in ${ka.has(scene) ? "A" : "B"}`);
      differing++;
      continue;
    }
    compared++;
    const r = await compareScene(scene, { a, b, out }, o);
    styled += r.styled;
    added += r.added;
    removed += r.removed;
    pixels += r.pixels;
    if (!r.differs) continue;
    differing++;
    say(`\n== ${scene}`);
    for (const line of r.lines) say(line);
  }
  say(
    `\nSUMMARY: ${compared} scenes compared, ${differing} differ; ${styled} elements with style changes, ${added} added, ${removed} removed, ${pixels} differing pixels. Pixel masks and report: ${out}`,
  );
  if (differing === 0) say("NO DIFFERENCES");
  return finish(differing === 0 ? EXIT.same : EXIT.differ);
}
