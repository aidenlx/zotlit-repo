import { AwsClient } from "aws4fetch";
import { resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  manifestFile,
  mediaBucket,
  mediaCacheControl,
  readManifest,
  scanMedia,
  uploadMissing,
  withMedia,
  writeManifest,
} from "../src/lib/media-store.ts";

const credentials = [
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
] as const;

const { dryRun } = await yargs(hideBin(process.argv))
  .scriptName("upload-media.ts")
  .usage(
    `$0 [--dry-run]\n\nUpload the screenshots (.webp) and the lesson and landing clips (.mp4) under public/img that the media store lacks, and record each one in ${manifestFile}.`,
  )
  .option("dry-run", {
    describe:
      "Upload nothing and leave the record as it is: print each key and whether a real run uploads it; without credentials, list every key as not checked",
    type: "boolean",
    default: false,
  })
  .epilogue(
    [
      `Bucket: ${mediaBucket}, through R2's S3 API. Each object is uploaded with its Content-Type and Cache-Control: ${mediaCacheControl}. The run uploads only keys that the bucket lacks; it never replaces or deletes an object.`,
      `Credentials, from the environment: ${credentials.join(", ")} (the S3 key pair of a token with Workers R2 Storage Bucket Item Read and Write on ${mediaBucket}).`,
      "A HEAD that answers other than 200 or 404, or a failed PUT, ends the run with an error.",
    ].join("\n"),
  )
  .strict()
  .version(false)
  .parse();

const packageRoot = resolve(import.meta.dirname, "..");
const media = scanMedia(packageRoot);
if (media.length === 0) {
  console.log("No media files under public/img: nothing to upload.");
  process.exit(0);
}

const [accessKeyId, secretAccessKey, accountId] = credentials.map(
  (name) => process.env[name],
);
if (!accessKeyId || !secretAccessKey || !accountId) {
  if (!dryRun) {
    throw new Error(`Set ${credentials.join(", ")}, or pass --dry-run.`);
  }
  for (const item of media) console.log(`not checked  ${item.key}`);
  console.log(
    `${media.length} keys; the bucket was not checked (no credentials).`,
  );
  process.exit(0);
}

const r2 = new AwsClient({
  accessKeyId,
  secretAccessKey,
  service: "s3",
  region: "auto",
});
const results = await uploadMissing(media, {
  fetch: (url, init) => r2.fetch(url, init),
  accountId,
  dryRun,
});
for (const { key, state } of results) console.log(`${state.padEnd(12)} ${key}`);
const sent = results.filter((r) => r.state !== "present").length;
console.log(
  `${media.length} keys, ${sent} ${dryRun ? "missing" : "uploaded"}.`,
);
if (!dryRun) {
  writeManifest(packageRoot, withMedia(readManifest(packageRoot), media));
  console.log(`Recorded ${media.length} files in ${manifestFile}.`);
}
