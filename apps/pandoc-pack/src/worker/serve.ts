import { buildFilterVariant } from "./filter/variant.ts";
import filterSource from "./filter/zotlit-cite.lua?raw";
import type {
  PandocMessage,
  PandocRequest,
  PandocResults,
} from "./protocol.ts";
import { CITE_FILTER_FILE } from "./protocol.ts";
import type { PandocRuntime } from "./runtime.ts";
import { createPandocRuntime } from "./runtime.ts";

export function servePandoc(scope: {
  onmessage: ((event: MessageEvent<PandocMessage>) => unknown) | null;
}): void {
  const filter = buildFilterVariant(filterSource, "sandbox");
  const outputLines: string[] = [];
  let pandoc: PandocRuntime | undefined;
  const run = async (
    request: PandocRequest,
  ): Promise<PandocResults[keyof PandocResults]> => {
    if (request.kind === "load") {
      pandoc = await createPandocRuntime(request.binary, (line) =>
        outputLines.push(line),
      );
      return null;
    }
    const { files, ...conversion } = request.conversion;
    return pandoc!.convert({
      ...conversion,
      files: { ...files, [CITE_FILTER_FILE]: filter },
    });
  };
  scope.onmessage = async ({ data: { request, reply } }) => {
    const answer = await run(request).then(
      (result) => ({ ok: true, result }),
      (error: unknown) => ({ ok: false, message: String(error) }),
    );
    reply.postMessage({ ...answer, outputLines: outputLines.splice(0) });
  };
}
