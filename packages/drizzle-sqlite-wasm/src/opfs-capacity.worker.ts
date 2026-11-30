import { loadSqliteWasm } from "./sqlite-wasm.ts";

function failure(run: () => unknown) {
  try {
    run();
    return [];
  } catch (error) {
    const causes: { name: string; reason?: string; message: string }[] = [];
    for (let cause = error; cause instanceof Error; cause = cause.cause)
      causes.push({
        name: cause.name,
        reason: (cause as Error & { reason?: string }).reason,
        message: cause.message,
      });
    return causes;
  }
}

async function exercise(wasm: Uint8Array<ArrayBuffer>) {
  const options = {
    wasm,
    storage: "opfs-sahpool",
    directory: "/capacity-test",
  } as const;
  using engine = await loadSqliteWasm(options);
  const main = engine.open({ file: "main.sqlite" });
  main.exec(
    "pragma journal_mode=delete;create table t(x integer);insert into t values(1)",
  );
  for (let i = 0; i < 5; i++) engine.open({ file: `fill${i}` }).close();
  const errors = [
    failure(() => main.exec("update t set x=2")),
    failure(() => main.db.run("update t set x=2")),
  ];
  const syntax = failure(() => main.exec("invalid SQL"));
  const before = main.db.get("select x from t");
  engine.remove("fill0");
  main.db.run("update t set x=2");
  const after = main.db.get("select x from t");
  engine.close();

  const prototype = FileSystemDirectoryHandle.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, "getFileHandle")!
    .value as FileSystemDirectoryHandle["getFileHandle"];
  let denied = 0;
  prototype.getFileHandle = function (name, options) {
    if (this.name === ".opaque" && options?.create) {
      denied++;
      return Promise.reject(
        new DOMException("fixture quota", "QuotaExceededError"),
      );
    }
    return original.call(this, name, options);
  };
  let retained;
  try {
    using limited = await loadSqliteWasm({ ...options, minimumCapacity: 8 });
    const database = limited.open({ file: "main.sqlite" });
    const row = database.db.get("select x from t");
    database.db.run("update t set x=3");
    limited.open({ file: "fill0" }).close();
    retained = {
      row,
      written: database.db.get("select x from t"),
      overflow: failure(() => limited.open({ file: "seventh" })),
    };
  } finally {
    prototype.getFileHandle = original;
  }

  using upgraded = await loadSqliteWasm({ ...options, minimumCapacity: 8 });
  for (const file of ["fill5", "fill6"]) upgraded.open({ file }).close();
  const oldRow = upgraded
    .open({ file: "main.sqlite" })
    .db.get("select x from t");
  const overflow = failure(() => upgraded.open({ file: "ninth" }));
  upgraded.close();
  using fresh = await loadSqliteWasm({
    ...options,
    directory: "/fresh",
    minimumCapacity: 8,
  });
  for (let i = 0; i < 8; i++) fresh.open({ file: `new${i}` }).close();
  const freshOverflow = failure(() => fresh.open({ file: "ninth" }));
  return {
    errors,
    syntax,
    before,
    after,
    retained,
    denied,
    oldRow,
    overflow,
    freshOverflow,
  };
}

self.onmessage = ({ data }: MessageEvent<Uint8Array<ArrayBuffer>>) => {
  void exercise(data).then(
    (result) => self.postMessage(result),
    (error: unknown) => self.postMessage({ error: String(error) }),
  );
};
