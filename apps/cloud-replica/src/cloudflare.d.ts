declare module "cloudflare:workers" {
  export interface DurableObjectState {
    readonly storage: import("@zotlit/page-store/durable-object").DurableObjectSqlStorage & {
      setAlarm(scheduledTime: number): Promise<void>;
      getAlarm(): Promise<number | null>;
      readonly sql: { readonly databaseSize: number };
      deleteAlarm(): Promise<void>;
      deleteAll(): Promise<void>;
      sync(): Promise<void>;
      readonly kv: {
        list(): Iterable<[string, unknown]>;
      };
    };
    readonly id: { toString(): string };
    abort(reason?: string): never;
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  }

  export abstract class DurableObject<Env = unknown> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}

declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
