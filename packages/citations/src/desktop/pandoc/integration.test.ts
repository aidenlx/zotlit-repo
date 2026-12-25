import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";

import {
  createPandocIntegrationHandlers,
  PANDOC_FILES_COMMAND,
} from "./integration.ts";

import { FILTER_SOURCE } from "#core/pandoc/filter/__fixtures__.ts";
import {
  pandocCliFilter,
  pandocDefaults,
  PANDOC_DEFAULTS_FILENAME,
  PANDOC_FILTER_FILENAME,
} from "#core/pandoc/filter/index.ts";

const PLUGIN_VERSION = "2.0.1-test";

describe("Pandoc integration CLI", () => {
  const handlers = createPandocIntegrationHandlers(
    PLUGIN_VERSION,
    Effect.succeed(FILTER_SOURCE),
  );

  it.effect(
    "returns the exact installed Pandoc Integration Pair in one response",
    () =>
      Effect.gen(function* () {
        const response = yield* handlers[PANDOC_FILES_COMMAND](cliInput({}));
        expect(JSON.parse(response)).toEqual({
          contractVersion: 3,
          command: PANDOC_FILES_COMMAND,
          pluginVersion: PLUGIN_VERSION,
          files: {
            [PANDOC_FILTER_FILENAME]: pandocCliFilter(FILTER_SOURCE),
            [PANDOC_DEFAULTS_FILENAME]: pandocDefaults,
          },
        });
      }),
  );
});
