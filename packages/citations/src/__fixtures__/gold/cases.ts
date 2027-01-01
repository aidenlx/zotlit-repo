import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

import type { CslItemData } from "@zotlit/db";

export interface GoldCase {
  id: string;
  class: string;
  style: string;
  locale?: string;
  items: CslItemData[];
  citations: {
    note: string;
    zotero: {
      composite?: true;
      items: {
        id: string;
        locator?: string;
        label?: string;
        prefix?: string;
        suffix?: string;
        "suppress-author"?: true;
      }[];
    };
  }[];
  target:
    | { kind: "entry"; id: string }
    | { kind: "citation"; index: number }
    | { kind: "document" };
  accept: string[];
  ruling: "rule" | "choice";
  authority: {
    source: string;
    at: string;
    quote: string;
    form: "published" | "adapted" | "derived";
  };
  why?: string;
}

export type Part = "dev" | "held-out";

export function readCases(part: Part) {
  const text =
    part === "dev"
      ? readFileSync(new URL("dev.json", import.meta.url), "utf8")
      : brotliDecompressSync(
          readFileSync(new URL("held-out.json.br", import.meta.url)),
        ).toString("utf8");
  return (JSON.parse(text) as { cases: GoldCase[] }).cases;
}

export const sources = JSON.parse(
  readFileSync(new URL("sources.json", import.meta.url), "utf8"),
) as Record<string, { title: string; url: string; edition: string }>;

const weights = JSON.parse(
  readFileSync(new URL("weights.json", import.meta.url), "utf8"),
) as Record<
  "entry" | "citation",
  Record<string, { weight: number; basis: string }>
>;

export function categoryOf({ target }: GoldCase) {
  return target.kind === "entry" ? "entry" : "citation";
}

export function weightOf(example: GoldCase) {
  const category = categoryOf(example);
  const value = weights[category][example.class]?.weight;
  if (value === undefined)
    throw new Error(`No ${category} weight for ${example.class}`);
  return value;
}
