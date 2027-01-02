import { createServer } from "node:http";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

const { port } = await yargs(hideBin(process.argv))
  .command("$0 [port]", "Print the body of each POST to /zotlit/v1/notify.")
  .positional("port", {
    type: "number",
    default: 9091,
    describe: "the port to listen on",
  })
  .strict()
  .version(false)
  .parse();

const server = createServer((req, res) => {
  if (req.method === "POST" && req.url === "/zotlit/v1/notify") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      console.log(
        `[${Temporal.Now.instant().toString({ smallestUnit: "millisecond" })}] ${body}`,
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1", () => {
  console.log(
    `capture server listening on http://127.0.0.1:${port}/zotlit/v1/notify`,
  );
});
