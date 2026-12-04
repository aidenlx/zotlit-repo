import { READ_ALL_ACCESS } from "./fake-zotero-api.ts";
import type { FakeAnswer, FakeZoteroApi } from "./fake-zotero-api.ts";

export const API_CONTROL_PATH = "/__fixture/api-control";

export const API_OPERATIONS = [
  "state",
  "backoff",
  "rate-limit",
  "unavailable",
  "hold",
  "release",
  "revoke-key",
  "add-key",
] as const;

type ApiOperation = (typeof API_OPERATIONS)[number];

export interface ApiControl {
  readonly operation: ApiOperation;
  readonly key?: string;
  readonly seconds?: number;
  readonly userID?: number;
}

function seconds(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Enter a positive whole number of seconds");
  return value;
}

function key(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Enter an API key");
  return value;
}

export class FixtureApiControls {
  #backoff: number | undefined;
  #unavailable: number | undefined;
  readonly #rateLimits = new Map<string, number>();
  #hold: { gate: Promise<void>; release: () => void } | undefined;

  get gate(): Promise<void> | undefined {
    return this.#hold?.gate;
  }

  release(): void {
    this.#hold?.release();
    this.#hold = undefined;
  }

  reset(): void {
    this.#backoff = undefined;
    this.#unavailable = undefined;
    this.#rateLimits.clear();
    this.release();
  }

  take(presented: string | null): { backoff: number | undefined; answer: FakeAnswer | undefined } {
    const backoff = this.#backoff;
    this.#backoff = undefined;
    let answer: FakeAnswer | undefined;
    if (this.#unavailable !== undefined) {
      answer = { status: 503, headers: { "Retry-After": String(this.#unavailable) }, body: "Service unavailable" };
      this.#unavailable = undefined;
    } else if (presented !== null && this.#rateLimits.has(presented)) {
      answer = { status: 429, headers: { "Retry-After": String(this.#rateLimits.get(presented)) }, body: "Request rate limit exceeded" };
      this.#rateLimits.delete(presented);
    }
    return { backoff, answer };
  }

  state(apis: readonly FakeZoteroApi[]) {
    return {
      held: this.#hold !== undefined,
      accounts: apis.map(({ userID, username, keys }) => ({ userID, username, keys: [...keys.keys()] })),
    };
  }

  apply(apis: readonly FakeZoteroApi[], input: unknown) {
    if (typeof input !== "object" || input === null || !("operation" in input))
      throw new Error("Choose an API control operation");
    const { operation, ...fields } = input as Record<string, unknown>;
    switch (operation) {
      case "state":
        break;
      case "backoff":
        this.#backoff = seconds(fields.seconds);
        break;
      case "rate-limit": {
        const target = key(fields.key);
        if (!apis.some((api) => api.keys.has(target))) throw new Error("No active API key");
        this.#rateLimits.set(target, seconds(fields.seconds));
        break;
      }
      case "unavailable":
        this.#unavailable = seconds(fields.seconds);
        break;
      case "hold":
        if (!this.#hold) {
          const { promise: gate, resolve: release } = Promise.withResolvers<void>();
          this.#hold = { gate, release };
        }
        break;
      case "release":
        this.release();
        break;
      case "revoke-key": {
        const target = key(fields.key);
        const account = apis.find((api) => api.keys.has(target));
        if (!account) throw new Error("No active API key");
        account.revokeKey(target);
        this.#rateLimits.delete(target);
        break;
      }
      case "add-key": {
        const target = key(fields.key);
        const account = apis.find((api) => api.userID === fields.userID);
        if (!account) throw new Error("Choose an account by user ID");
        if (apis.some((api) => api.keys.has(target))) throw new Error("API key already exists");
        account.addKey(target, {
          user: READ_ALL_ACCESS.user,
          ...(account.groups.size > 0 && { groups: READ_ALL_ACCESS.groups }),
        });
        break;
      }
      default:
        throw new Error("Choose an API control operation");
    }
    return this.state(apis);
  }
}

export async function requestApiControl(address: string, control: ApiControl) {
  const response = await fetch(new URL(API_CONTROL_PATH, address), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(control),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<ReturnType<FixtureApiControls["state"]>>;
}
