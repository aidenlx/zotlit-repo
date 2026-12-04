#!/usr/bin/env node
import { text } from "node:stream/consumers";

const report = JSON.parse(await text(process.stdin)) as {
  findings: { severity: string; path?: string; message: string }[];
};
const blocking = report.findings.filter(
  (finding) => finding.severity !== "info",
);
for (const { severity, path, message } of blocking)
  console.error(`${severity}: ${path ? `${path}: ` : ""}${message}`);
if (blocking.length > 0) process.exit(1);
