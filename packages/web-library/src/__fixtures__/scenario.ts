import { openParityPair, PARITY_USER } from "@zotlit/db/replica/parity-pair";
import type {
  ParityPair,
  ParityPairOptions,
} from "@zotlit/db/replica/parity-pair";
import type { KeyDescription as WebApiKey } from "@zotlit/zotero-api";

import { FakeZoteroApi, READ_ALL_ACCESS } from "./fake-zotero-api.ts";

export { READ_ALL_ACCESS };

export interface ScenarioApi extends Disposable {
  readonly api: FakeZoteroApi;
  readonly key: string;
  readonly pair: ParityPair;
}

export function newApiKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function openScenarioApi(
  access: WebApiKey["access"] = READ_ALL_ACCESS,
  { seed }: Pick<ParityPairOptions, "seed"> = {},
): ScenarioApi {
  const pair = openParityPair({ ...(seed && { seed }) });
  const api = new FakeZoteroApi(PARITY_USER);
  api.loadLibraries(pair.records);
  const key = newApiKey();
  api.addKey(key, access);
  return { api, key, pair, [Symbol.dispose]: () => pair[Symbol.dispose]() };
}
