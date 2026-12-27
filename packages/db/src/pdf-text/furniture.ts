import { printedLabels } from "./page-label.ts";
import type { PrintedPage } from "./page-source.ts";
import { resultOf } from "./page-source.ts";
import { furnitureFinder } from "./page-text.ts";

export type { PrintedPage } from "./page-source.ts";
export { NEAR_PAGES } from "./page-text.ts";

export const furnitureLinesByPage = (
  pages: readonly PrintedPage[],
): number[][] => {
  const furnitureOn = furnitureFinder(pages, resultOf(printedLabels(pages)));
  return pages.map((_, page) => furnitureOn(page));
};
