import type { SearchOptions } from "@zotlit/item-query/cost-search";
import { COST_SHAPES, searchCost } from "@zotlit/item-query/cost-search";

export default {
  async fetch(request: Request) {
    const { index, options } = (await request.json()) as {
      index: number;
      options: SearchOptions;
    };
    return Response.json(
      searchCost(
        COST_SHAPES[index]!,
        options,
        () => performance.now() * 1_000_000,
      ),
    );
  },
};
