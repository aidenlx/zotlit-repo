import type { UnitFields } from "./model.ts";

export interface Mark {
  readonly position: string;
  readonly sortIndex: string;
  readonly pageLabel: string;
  readonly text: string;
}

const NO_MARK: Mark = { position: "", sortIndex: "", pageLabel: "", text: "" };

export const markUnit = ({ position, sortIndex, pageLabel, text }: Mark) =>
  JSON.stringify({ position, sortIndex, pageLabel, text });

export const markOf = ({ mark }: UnitFields): Mark =>
  mark ? (JSON.parse(mark) as Mark) : NO_MARK;
