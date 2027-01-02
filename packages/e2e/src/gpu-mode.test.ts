import { expect, it } from "vitest";

import { featuresOffGpu } from "./gpu-mode.ts";

it("names each feature that Chromium draws in software", () => {
  expect(featuresOffGpu({ gpu_compositing: "disabled_software" })).toEqual([
    "gpu_compositing: disabled_software",
    "webgl: absent",
  ]);
});
