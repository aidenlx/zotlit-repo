// Copyright 2018-2024 the Deno authors. All rights reserved. MIT license.

import type { ParseOptions } from "./ini-map.ts";
import { IniMap } from "./ini-map.ts";
export function parse(
  text: string,
  options?: ParseOptions,
): Record<string, unknown> {
  return IniMap.from(text, options).toObject();
}
