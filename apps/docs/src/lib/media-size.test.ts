import { globSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const publicDir = resolve(import.meta.dirname, "../../public");
const limit = 1_000_000;

it("keeps each file in public/img under 1 MB, because Git keeps every version", () => {
  const large = globSync("img/**/*.*", { cwd: publicDir })
    .map((path) => ({ path, bytes: statSync(resolve(publicDir, path)).size }))
    .filter(({ bytes }) => bytes >= limit);
  expect(
    large,
    "Compress the image with cwebp, or shorten and re-encode the clip",
  ).toEqual([]);
});
