import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

export const RECALC_RATIO_LIMIT = 2;

const CONTROL = {
  name: "control rule",
  css: ".zt-control:is(:where(.zt-control-group):has(:focus-visible) *){opacity:1}",
};

const HOST_ANCHOR_RULE = "body:has(.zt-probe-flag) .view-header-title{order:0}";

export interface RecalcMeasure {
  readonly name: string;
  readonly offMs: number;
  readonly onMs: number;
}

const ratio = ({ onMs, offMs }: RecalcMeasure) => onMs / offMs;

export function recalcFailures(
  sheets: readonly RecalcMeasure[],
  control: RecalcMeasure,
): string[] {
  if (ratio(control) <= RECALC_RATIO_LIMIT)
    return [
      `the control rule, a known costly selector, measures ${ratio(control).toFixed(2)} times the time with no sheet (limit ${RECALC_RATIO_LIMIT}), so this measure cannot see a costly selector and proves nothing about the shipped sheets.`,
    ];
  return sheets
    .filter((sheet) => ratio(sheet) > RECALC_RATIO_LIMIT)
    .map(
      (sheet) =>
        `${sheet.name} makes the style recalculation after one insert ${ratio(sheet).toFixed(1)} times as slow as with the sheet off (${sheet.onMs.toFixed(2)} ms against ${sheet.offMs.toFixed(2)} ms, limit ${RECALC_RATIO_LIMIT}): one of its selectors makes Chromium recalculate elements outside ZotLit's DOM (apps/obsidian/policies/tailwind-first.md).`,
    );
}

const PAGE = String.raw`
async (cfg) => {
  const add = (css) => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    return style.sheet;
  };
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = cfg.obsidianCss;
  await new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => reject(new Error("cannot load " + cfg.obsidianCss));
    document.head.appendChild(link);
  });
  add(cfg.hostRule);
  document.body.className = "theme-dark show-view-header";
  document.body.innerHTML =
    '<div class="app-container"><div class="horizontal-main-container"><div class="workspace"><div class="workspace-split mod-vertical mod-root"><div class="workspace-tabs"><div class="workspace-tab-container"><div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="markdown"><div class="view-header"><div class="view-header-title">t</div></div><div class="view-content"></div></div></div></div></div></div></div></div></div>';
  let html = "";
  for (let table = 0; table < 12; table++) {
    html += "<table>";
    for (let row = 0; row < 100; row++)
      html += "<tr>" + "<td>cell</td>".repeat(6) + "</tr>";
    html += "</table>";
  }
  html += '<div class="callout"><div class="callout-title"><div class="callout-icon"></div><div class="callout-title-inner">t</div></div><div class="callout-content"><p>x</p></div></div>'.repeat(300);
  document.querySelector(".view-content").innerHTML = html;
  const host = document.querySelector(".view-header");
  const insert = () => {
    const start = performance.now();
    for (let turn = 0; turn < cfg.batch; turn++) {
      const el = document.createElement("div");
      el.className = "callout";
      host.appendChild(el);
      getComputedStyle(el).getPropertyValue("--callout-icon");
      el.remove();
      getComputedStyle(document.body).opacity;
    }
    return (performance.now() - start) / cfg.batch;
  };
  const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];
  const measures = [];
  for (const { name, css } of cfg.sheets) {
    const sheet = add(css);
    const times = { off: [], on: [] };
    for (let turn = -1; turn < cfg.iterations; turn++)
      for (const state of ["off", "on"]) {
        sheet.disabled = state === "off";
        insert();
        if (turn >= 0) times[state].push(insert());
      }
    sheet.disabled = true;
    measures.push({ name, offMs: median(times.off), onMs: median(times.on) });
  }
  return measures;
}
`;

export async function measureStyleRecalc(options: {
  readonly electron: string;
  readonly obsidianCss: string;
  readonly sheets: readonly { readonly name: string; readonly css: string }[];
}): Promise<{ sheets: RecalcMeasure[]; control: RecalcMeasure }> {
  await using resources = new AsyncDisposableStack();
  const folder = resources.adopt(
    await mkdtemp(join(tmpdir(), "zt-style-recalc-")),
    (path) => rm(path, { recursive: true, force: true }),
  );
  const config = {
    obsidianCss: pathToFileURL(options.obsidianCss).href,
    hostRule: HOST_ANCHOR_RULE,
    sheets: [...options.sheets, CONTROL],
    iterations: 15,
    batch: 5,
  };
  const script = join(folder, "main.cjs");
  await writeFile(
    join(folder, "index.html"),
    "<!doctype html><title>r</title>",
  );
  await writeFile(
    script,
    `
const { app, BrowserWindow } = require("electron");
app.dock?.hide();
app.setPath("userData", ${JSON.stringify(join(folder, "profile"))});
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false });
  try {
    await window.loadFile(${JSON.stringify(join(folder, "index.html"))});
    const result = await window.webContents.executeJavaScript(${JSON.stringify(`(${PAGE})(${JSON.stringify(config)})`)});
    process.stdout.write("STYLE_RECALC=" + JSON.stringify(result) + "\\n");
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { stdout } = await promisify(execFile)(options.electron, [script], {
    timeout: 120_000,
    env,
  }).catch((error: unknown) => {
    throw new Error(
      `The style recalculation measure failed in ${options.electron}. On Linux, Electron needs a display: run the command under xvfb-run.`,
      { cause: error },
    );
  });
  const line = stdout
    .split("\n")
    .find((each) => each.startsWith("STYLE_RECALC="));
  if (!line) throw new Error("Missing STYLE_RECALC in the Electron output");
  const measures = JSON.parse(
    line.slice("STYLE_RECALC=".length),
  ) as RecalcMeasure[];
  const flat = measures.find(({ offMs }) => !(offMs > 0));
  if (flat)
    throw new Error(
      `The style recalculation measure read ${flat.offMs} ms with ${flat.name} off, so it has no base time to compare with`,
    );
  return { sheets: measures.slice(0, -1), control: measures.at(-1)! };
}
