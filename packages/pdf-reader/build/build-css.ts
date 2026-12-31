import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { Features, transform } from "lightningcss";
import type { Selector, SelectorComponent } from "lightningcss";
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

const packageRoot = resolve(import.meta.dirname, "..");
const require = createRequire(join(packageRoot, "package.json"));
const stylesDir = join(packageRoot, "src/core/styles");
const pdfjsDist = join(
  dirname(require.resolve("@zotlit/pdfjs/package.json")),
  "dist",
);
const { output } = await yargs(hideBin(process.argv))
  .command("$0 [output]", "Build the stylesheet of the Reader.")
  .positional("output", {
    type: "string",
    default: "src/generated/styles.css",
    describe: "the file to write, from the package folder",
  })
  .strict()
  .version(false)
  .parse();
const target = resolve(packageRoot, output);

const ROOT: SelectorComponent = { type: "class", name: "zpr-root" };
const DESCENDANT: SelectorComponent = {
  type: "combinator",
  value: "descendant",
};

function scoped(selector: Selector): Selector {
  const [first, ...rest] = selector;
  if (first?.type === "pseudo-class" && first.kind === "root") {
    return [ROOT, ...rest];
  }
  if (first?.type === "type" && (first.name === "html" || first.name === "body")) {
    return [ROOT, ...rest];
  }
  return [ROOT, DESCENDANT, ...selector];
}

const FORM_CANVAS = "the appearance canvases of a check box precede its one input (#setAnnotationCanvasMap of annotation_layer.js), so a later :checked sibling is that input checked, and a later :enabled or :disabled sibling is that input";
const EDITOR_OFF = "the Reader runs pdf.js with annotationEditorMode DISABLE, so this element never mounts";
const VIEWER_APP = "an element of the pdf.js viewer app, which the Reader does not mount";

// The :has() rules of pdf_viewer.css that would make Chromium restyle Obsidian
// beyond the Reader (policies/has-selectors.md): each is dropped or rewritten
// to a form with the same matches and specificity.
const PDFJS_HAS: readonly {
  readonly selector: string;
  readonly replace?: string;
  readonly reason: string;
}[] = [
  { selector: ".annotationLayer section:has(div.annotationContent) canvas.annotationContent", reason: `only the annotation editor adds a div.annotationContent, and ${EDITOR_OFF}` },
  { selector: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) [data-canvas-name="checked"]:has(~ input:checked)', replace: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) canvas[data-canvas-name="checked"]:has(~ :checked)', reason: FORM_CANVAS },
  { selector: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) [data-canvas-name="checked"]:has(~ input:not(:checked))', replace: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) canvas[data-canvas-name="checked"]:where(:has(~ :enabled, ~ :disabled)):not(:has(~ :checked))', reason: FORM_CANVAS },
  { selector: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) [data-canvas-name="unchecked"]:has(~ input:checked)', replace: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) canvas[data-canvas-name="unchecked"]:has(~ :checked)', reason: FORM_CANVAS },
  { selector: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) [data-canvas-name="unchecked"]:has(~ input:not(:checked))', replace: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) canvas[data-canvas-name="unchecked"]:where(:has(~ :enabled, ~ :disabled)):not(:has(~ :checked))', reason: FORM_CANVAS },
  { selector: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton):has([data-canvas-name="checked"]) input:checked', replace: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) [data-canvas-name="checked"] ~ input:checked', reason: FORM_CANVAS },
  { selector: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton):has([data-canvas-name="unchecked"]) input:not(:checked)', replace: '.annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton) [data-canvas-name="unchecked"] ~ input:not(:checked)', reason: FORM_CANVAS },
  { selector: "#addSignatureDialog .mainContainer #addSignatureActionContainer #addSignatureControls #horizontalContainer #addSignatureDescriptionContainer:has(input:disabled) > label", reason: VIEWER_APP },
  { selector: ":is(.annotationEditorLayer :is(.freeTextEditor, .inkEditor, .stampEditor, .highlightEditor, .signatureEditor), .textLayer) .editToolbar:has(:focus-visible)", reason: EDITOR_OFF },
  { selector: ".annotationEditorLayer .highlightEditor .editToolbar .buttons .colorPicker:has(.dropdown:not(.hidden))", reason: EDITOR_OFF },
  { selector: ".annotationEditorLayer .highlightEditor .editToolbar .buttons .colorPicker:has(.dropdown:not(.hidden)):after", reason: EDITOR_OFF },
  { selector: "#viewsManager #viewsManagerHeader #viewsManagerTitle:not(:has(#viewsManagerHeaderLabel ~ button:not([hidden]))):after", reason: VIEWER_APP },
  { selector: "#viewsManager #viewsManagerContent #thumbnailsView > .thumbnail:not(#viewsManager #viewsManagerContent #thumbnailsView > .thumbnail:has(input))", reason: VIEWER_APP },
  { selector: '#viewsManager #viewsManagerContent #thumbnailsView > .thumbnail:has([aria-current="page"]):not(.isDragging) > .thumbnailImageContainer:after', reason: VIEWER_APP },
  { selector: '.pdfViewer .page:has(> .canvasWrapper > canvas[role="presentation"])', reason: "src/core/styles/viewer.css sets --page-bg-color: transparent on each page, so the page background is already transparent" },
];

function parseSelectors(text: string): Selector[] {
  const selectors: Selector[] = [];
  transform({
    filename: "selector.css",
    code: Buffer.from(`${text}{}`),
    visitor: {
      Rule: {
        style(rule) {
          selectors.push(...rule.value.selectors);
        },
      },
    },
  });
  return selectors;
}

function withoutCostlyHas(filename: string, code: Uint8Array): Uint8Array {
  const entries = new Map(
    PDFJS_HAS.map((entry) => [
      JSON.stringify(parseSelectors(entry.selector)[0]),
      { ...entry, replace: entry.replace ? parseSelectors(entry.replace) : [], seen: false },
    ]),
  );
  const pruned = transform({
    filename,
    code,
    visitor: {
      Rule: {
        style(rule) {
          let changed = false;
          const selectors = rule.value.selectors.flatMap((selector) => {
            const entry = entries.get(JSON.stringify(selector));
            if (!entry) return [selector];
            entry.seen = true;
            changed = true;
            return entry.replace;
          });
          if (!changed) return;
          if (selectors.length === 0) return [];
          return { ...rule, value: { ...rule.value, selectors } };
        },
      },
    },
  }).code;
  const missing = [...entries.values()].filter(({ seen }) => !seen);
  if (missing.length > 0)
    throw new Error(
      `pdf_viewer.css no longer holds ${missing.map(({ selector }) => JSON.stringify(selector)).join(", ")}: update PDFJS_HAS in build/build-css.ts`,
    );
  return pruned;
}

async function tailwindLayers(): Promise<string> {
  const source = await readFile(join(stylesDir, "index.css"), "utf8");
  const compiler = await compile(source, {
    base: stylesDir,
    onDependency: () => {},
  });
  const scanner = new Scanner({ sources: compiler.sources });
  return compiler.build(scanner.scan());
}

async function scopedViewerCss(): Promise<string> {
  const filename = join(pdfjsDist, "pdf_viewer.css");
  const code = await readFile(filename);
  const flat = transform({
    filename,
    code,
    include: Features.Nesting,
  }).code;
  return transform({
    filename,
    code: withoutCostlyHas(filename, flat),
    visitor: {
      Selector: scoped,
      Url(url) {
        if (!url.url.startsWith("images/")) return url;
        const bytes = readFileSync(join(pdfjsDist, url.url));
        return {
          ...url,
          url: `data:image/svg+xml;base64,${bytes.toString("base64")}`,
        };
      },
    },
  }).code.toString();
}

const kitSheetCss = await readFile(
  fileURLToPath(import.meta.resolve("@zotlit/obsidian-kit/components/sheet.css")),
  "utf8",
);

const parts = [
  await tailwindLayers(),
  await scopedViewerCss(),
  await readFile(join(stylesDir, "viewer.css"), "utf8"),
  await readFile(join(stylesDir, "obsidian-reset.css"), "utf8"),
  await readFile(join(packageRoot, "src/obsidian/embed.css"), "utf8"),
  await readFile(join(packageRoot, "src/obsidian/lower-edge.css"), "utf8"),
  await readFile(join(packageRoot, "src/obsidian/popover.css"), "utf8"),
  kitSheetCss.replaceAll("zt-sheet", "zpr-sheet"),
  await readFile(join(packageRoot, "src/obsidian/sheet.css"), "utf8"),
];
await mkdir(dirname(target), { recursive: true });
await writeFile(target, parts.join("\n"));
