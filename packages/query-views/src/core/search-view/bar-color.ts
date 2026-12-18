type Rgb = readonly [number, number, number];

/** The ground of a side pane in Obsidian's light theme (--background-secondary), the darkest ground that the view shows on. */
const LIGHT_GROUND: Rgb = [0xf6, 0xf6, 0xf6];

/** WCAG 2 non-text contrast: a bar is the only visual sign of the color of an annotation. */
export const BAR_CONTRAST = 3;

const HEX = /^#[\da-f]{6}$/iu;

export function hexRgb(hex: string): Rgb | null {
  if (!HEX.test(hex)) return null;
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return [channel(1), channel(3), channel(5)];
}

const linear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const luminance = ([red, green, blue]: Rgb) =>
  0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);

export function contrast(a: Rgb, b: Rgb): number {
  const [first, second] = [luminance(a), luminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const hexOf = (rgb: Rgb) =>
  `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

const darkened = ([red, green, blue]: Rgb, share: number): Rgb => {
  const scale = (channel: number) => Math.round((channel * share) / 100);
  return [scale(red), scale(green), scale(blue)];
};

/** The bar of an annotation color in the light theme: the color mixed with black in sRGB, as little as it takes to stand 3:1 against the ground. Null for a value that is no 6-digit hex color. */
export function lightThemeBar(hex: string): string | null {
  const rgb = hexRgb(hex);
  if (rgb === null) return null;
  for (let share = 100; share > 0; share--) {
    const bar = darkened(rgb, share);
    if (contrast(bar, LIGHT_GROUND) >= BAR_CONTRAST) return hexOf(bar);
  }
  return hexOf([0, 0, 0]);
}
