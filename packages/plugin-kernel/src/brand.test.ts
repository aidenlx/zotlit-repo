// @vitest-environment happy-dom

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import mark from "@zotlit/brand/zotlit-mark-16.svg?raw";
import wordmark from "@zotlit/brand/zotlit-wordmark.svg?raw";
import { regex } from "@zotlit/config/regex";

import { PALETTE, brandPaths } from "./brand.ts";

it("reads a logo's paths by their canonical ink, in order", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><g><path d="M0 0" fill="#1E3A5F"/></g><g><path d="M1 1" fill="#e8622c"/><path d="M2 2" fill="#1E3A5F"/></g></svg>`;
  expect(brandPaths(svg)).toEqual({ ink: ["M0 0", "M2 2"], accent: ["M1 1"] });
  expect(brandPaths(svg, 1)).toEqual({ ink: ["M2 2"], accent: ["M1 1"] });
});

it("refuses a fill outside the two inks, and a group the logo does not have", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" fill="#000"/></svg>`;
  expect(() => brandPaths(svg)).toThrow("#000");
  expect(() => brandPaths(svg, 0)).toThrow("group 0");
});

it("finds the 16-unit mark's two inks, and the wordmark's glyphs after its own mark", () => {
  const cut = brandPaths(mark);
  expect([cut.ink.length, cut.accent.length]).toEqual([1, 1]);
  const glyphs = brandPaths(wordmark, 1);
  expect([glyphs.ink.length, glyphs.accent.length]).toEqual([3, 3]);
  const own = brandPaths(wordmark, 0);
  expect([own.ink.length, own.accent.length]).toEqual([1, 1]);
});

describe("each logo file takes the inks of the palette", () => {
  const folder = join(import.meta.dirname, "../../../assets/logo");
  const { ink, accent, knockout } = PALETTE;
  const darkScheme = regex(
    "@media\\s*\\(prefers-color-scheme:\\s*dark\\)\\s*\\{((?:[^{}]*\\{[^{}]*})*[^{}]*)}",
    "g",
  );
  const color = regex(
    '\\b(?:fill|stroke|stop-color|color)\\s*(?:=\\s*"([^"]*)"|:\\s*([^;}"]+))',
    "g",
  );
  const sorted = (values: Iterable<string>) =>
    [...new Set(values)].toSorted((a, b) => a.localeCompare(b));
  const colors = (svg: string) =>
    sorted(
      [...svg.matchAll(color)].map(([, attribute, declaration]) =>
        (attribute ?? declaration ?? "").trim().toUpperCase(),
      ),
    );
  const logos = readdirSync(folder, {
    encoding: "utf8",
    recursive: true,
  }).filter((name) => name.endsWith(".svg"));

  it.each(logos)("%s", (name) => {
    const svg = readFileSync(join(folder, name), "utf8");
    const inks = name.includes("tile")
      ? [ink.light, accent.light, knockout]
      : name.endsWith("-dark.svg")
        ? [ink.dark, accent.dark]
        : [ink.light, accent.light];
    expect({
      plain: colors(svg.replaceAll(darkScheme, "")),
      inDarkScheme: colors(
        [...svg.matchAll(darkScheme)].map(([, rules]) => rules).join("\n"),
      ),
    }).toEqual({
      plain: sorted(inks),
      inDarkScheme: name.endsWith("-auto.svg")
        ? sorted([ink.dark, accent.dark])
        : [],
    });
  });
});
