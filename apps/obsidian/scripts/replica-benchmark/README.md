# Run the replica benchmark

Use a development build of ZotLit and a dedicated test vault. The loop installs that build in the selected vault and enables ZotLit. It leaves the vault's ZotLit settings in place. Each run creates its own temporary OPFS directory and removes it when the run ends.

From the repository root, run a small fixture on desktop with the vault's name and ID.

```sh
pnpm --filter @zotlit/obsidian bench:replica \
  --target desktop --vault Test --vault-id <id> --host 127.0.0.1 \
  --matrix workloads --profiles small --cases small@1#1/small-import --runs 1
```

For a phone run, start Obsidian in a fresh process and put `pnpm device-slot run --device iphone --measure --` before the command. Keep the test vault in the foreground and the phone unlocked. Use `--target ios --vault Test --host <Mac-address>`. The phone must be able to reach the fixture server on the Mac. The default control port is 8765. Use `--port` to select another one.

To run manually, start the server with `--target none`. Copy `main.js`, `manifest.json`, and `styles.css` from `apps/obsidian/.scratch/replica-benchmark/plugin/` to the test vault's ZotLit plugin folder and enable ZotLit. Select **ZotLit: Run replica benchmark** to run every case once. The loop builds the server address into that development plugin. A standalone development build uses http://127.0.0.1:8765. The automated loop can select cases and set the number of runs.

Use `--matrix workloads` for the seeded library profiles, `perceived` or `common` for interactive operations, and `apply` for sync measurements. The loop builds the product Worker and the benchmark module from this checkout. The development host checks the digest of `benchmark.mjs` before loading it. This digest pins only that module. The Worker source, the floor piece, and the wasm arrive from the Mac over plain HTTP without a digest check. This is acceptable only because this loading path exists in development builds. Use it with the dedicated test vault on a trusted development network.

The loop writes the results under `apps/obsidian/.scratch/replica-benchmark/results/`. The vault keeps its progress, last result, and per-run results in the ZotLit plugin's `replica-benchmark/` directory.
