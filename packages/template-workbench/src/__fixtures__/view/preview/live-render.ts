import { afterAll, beforeAll } from "vitest";

import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

import {
  createRenderFixture,
  renderPreviewProfile,
} from "#__fixtures__/view/preview/render.ts";
import type { RenderRequest } from "#core/render/request.ts";

export function livePreview(options: { javascript?: boolean } = {}) {
  let fixture: Awaited<ReturnType<typeof createRenderFixture>>;
  beforeAll(async () => {
    fixture = await createRenderFixture(options);
  });
  afterAll(() => fixture[Symbol.asyncDispose]());
  return (
    source: string,
    snapshot: ItemSnapshot,
    selection: Pick<RenderRequest, "annotation" | "mode"> = {},
  ) => renderPreviewProfile(fixture.deps, { source, snapshot, ...selection });
}
