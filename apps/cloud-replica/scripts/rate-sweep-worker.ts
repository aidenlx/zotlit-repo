import type { ClassRequest } from "@zotlit/item-query/rate-sweep";
import { measureClass } from "@zotlit/item-query/rate-sweep";

/** In local workerd, performance.now() moves while a turn runs, in steps of 1 ms. Batch the calls for at least 2 ms in screening and 8 ms in measurement. */
const now = () => performance.now() * 1_000_000;

export default {
  async fetch(request: Request): Promise<Response> {
    const classRequest = (await request.json()) as ClassRequest;
    return Response.json(
      measureClass(classRequest, {
        coarse: { now, minNs: 2_000_000, runs: 2 },
        precise: { now, minNs: 8_000_000, runs: 3 },
      }),
    );
  },
};
