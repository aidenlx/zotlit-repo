import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";

export type WriterForm = "zotero9" | "zotero10";

export type WriterCommand =
  | { readonly op: "update" }
  | { readonly op: "grow" }
  | { readonly op: "delete" }
  | { readonly op: "checkpoint"; readonly mode: "PASSIVE" | "TRUNCATE" }
  | { readonly op: "close" };

export interface WriterReply {
  readonly ok: boolean;
  readonly sequence: number;
  readonly error?: string;
}

const ROWS = 2_000;

const value = (sequence: number) =>
  String(sequence).padStart(12, "0") + "x".repeat(88);

function main(path: string, form: WriterForm): void {
  const sqlite = new DatabaseSync(path);
  sqlite.exec("PRAGMA page_size = 32768");
  sqlite.exec("PRAGMA main.locking_mode = EXCLUSIVE");
  if (form === "zotero10") {
    sqlite.exec("PRAGMA journal_mode = WAL");
    sqlite.exec("PRAGMA synchronous = NORMAL");
  }
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
  );
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS commits (id INTEGER PRIMARY KEY, sequence TEXT NOT NULL)",
  );
  sqlite.exec("BEGIN");
  const seed = sqlite.prepare("INSERT OR IGNORE INTO entries VALUES (?, ?)");
  for (let id = 1; id <= ROWS; id += 1) seed.run(id, value(0));
  sqlite.exec(`INSERT OR IGNORE INTO commits VALUES (1, '${value(0)}')`);
  sqlite.exec("COMMIT");
  const mark = sqlite.prepare("UPDATE commits SET sequence = ? WHERE id = 1");
  const update = sqlite.prepare("UPDATE entries SET value = ? WHERE id = ?");
  const insert = sqlite.prepare("INSERT INTO entries (value) VALUES (?)");
  const remove = sqlite.prepare(
    "DELETE FROM entries WHERE id = (SELECT max(id) FROM entries)",
  );
  let sequence = 0;
  const reply = (message: WriterReply) =>
    process.stdout.write(`${JSON.stringify(message)}\n`);
  const commit = (change: () => void) => {
    sequence += 1;
    sqlite.exec("BEGIN");
    change();
    mark.run(value(sequence));
    sqlite.exec("COMMIT");
  };
  reply({ ok: true, sequence });
  createInterface({ input: process.stdin }).on("line", (line) => {
    const command = JSON.parse(line) as WriterCommand;
    try {
      switch (command.op) {
        case "update":
          commit(() => update.run(value(sequence), 1 + ((sequence * 7) % ROWS)));
          break;
        case "grow":
          commit(() => {
            for (let row = 0; row < 40; row += 1) insert.run("g".repeat(2_000));
          });
          break;
        case "delete":
          commit(() => remove.run());
          break;
        case "checkpoint":
          sqlite.exec(`PRAGMA wal_checkpoint(${command.mode})`);
          break;
        case "close":
          sqlite.close();
          reply({ ok: true, sequence });
          process.exit(0);
      }
      reply({ ok: true, sequence });
    } catch (error) {
      reply({ ok: false, sequence, error: String(error) });
    }
  });
}

if (process.argv[1] === import.meta.filename)
  main(process.argv[2]!, process.argv[3] as WriterForm);
