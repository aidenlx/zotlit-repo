/** The TypeScript content mapper of `.sql` files: JSON-RPC with `Content-Length` frames on stdio. */
import { regex } from "@zotlit/config/regex";

import { answerFor, save } from "./answers.ts";

interface Request {
  readonly id: number;
  readonly method: string;
  readonly params: { readonly fileName: string; readonly content: string };
}

const methods: Record<string, (params: Request["params"]) => unknown> = {
  initialize: () => ({ positionEncoding: "utf-16", diagnosticSource: "sql" }),
  openProject: () => ({}),
  closeProject: () => null,
  transform: ({ fileName, content }) => answerFor(fileName, content),
};

async function reply({ id, method, params }: Request): Promise<void> {
  const answer = await Promise.try(methods[method]!, params).then(
    (result) => ({ result }),
    (error: unknown) => ({
      error: { code: -32603, message: (error as Error).stack },
    }),
  );
  const body = JSON.stringify({ jsonrpc: "2.0", id, ...answer });
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

const LENGTH = regex("Content-Length: (?<length>\\d+)", "u");

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const header = buffer.indexOf("\r\n\r\n");
    if (header < 0) return;
    const { length } = LENGTH.exec(buffer.toString("ascii", 0, header))!.groups;
    const end = header + 4 + Number(length);
    if (buffer.length < end) return;
    void reply(JSON.parse(buffer.toString("utf8", header + 4, end)) as Request);
    buffer = buffer.subarray(end);
  }
});
process.stdin.on("end", () => {
  save();
  process.exit();
});
