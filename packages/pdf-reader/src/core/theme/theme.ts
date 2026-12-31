export interface PageTheme {
  readonly background: string | null;
  readonly invert: boolean;
}

export const plainPage: PageTheme = { background: null, invert: false };

const DARK_BELOW = 128;

export function lightness([r = 0, g = 0, b = 0]: Iterable<number>): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function readPaper(root: HTMLElement): PageTheme {
  const { ownerDocument: document } = root;
  const probe = document.createElement("div");
  probe.className = "zpr:bg-paper";
  root.append(probe);
  const color = document.defaultView!.getComputedStyle(probe).backgroundColor;
  probe.remove();
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = color || "#fff";
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
  const alpha = a / 255;
  return {
    background: `rgba(${r}, ${g}, ${b}, ${alpha})`,
    invert: lightness([r, g, b]) * alpha + 255 * (1 - alpha) < DARK_BELOW,
  };
}

export function samePageTheme(a: PageTheme, b: PageTheme): boolean {
  return a.background === b.background && a.invert === b.invert;
}
