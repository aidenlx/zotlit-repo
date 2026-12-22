# The Cloud Replica Build and its store

ZotLit Cloud deploys this script as a Worker of its own and holds none of its source. CI builds it from `next` and stores it as an asset of the release `cloud-replica-builds` of this repository.

## Pack

`node --import ./packages/config/sql-register.ts apps/cloud-replica/scripts/pack.ts --out <folder>` writes `cloud-replica-<digest>.tar.gz`. It needs the Tokenizer Build: run `node packages/search-tokenizer/scripts/tokenizer-build.ts` first.

The **build digest** is the SHA-256 of the build with a placeholder in place of the commit. So each input that changes a byte of the build changes the digest, with no list of inputs, and a push that changes no other byte stores no new asset. The version in `apps/obsidian/package.json` is such an input. Two packs of one tree must give the same bytes.

## Workflows

`cloud-replica-build.yml` packs and tests on each pull request into `next` and each push to `next`. A push whose digest the store does not hold attests and uploads the tarball; a pull request writes nothing.

Only the store job of this workflow and the store job of the Tokenizer Build hold the write token. Neither has a checkout or runs a script of this repository. Keep it so.

## Fetch and check a build

Copy `scripts/store.ts`: it imports only Node, 24.4 or later, so keep it free of other imports.

- `node store.ts look-up <digest>` prints `found` or `absent`, and the address of the asset.
- `node store.ts fetch <digest> --out <folder>` downloads the build, checks it, and replaces `--out`. It prints the SHA-256 of the asset to pin.

The order of the checks in `fetch` is a rule:

1. Refuse an `--out` that it cannot replace, before it removes anything.
2. Verify the attestation: this repository, the workflow `cloud-replica-build.yml`, `refs/heads/next`.
3. Read the tar in memory with the strict reader, and refuse a tar that is not byte for byte the one that `pack.ts` writes. No `tar` program runs.
4. Compute the build digest again. Before it holds, read no meaning from a byte apart from the tar headers, `BUILD_DIGEST` and `REVISION`; `manifest.json` comes after it.
5. Write the files in a folder beside `--out`, then move it into place.

The digest leaves the commit out, so another commit passes steps 3 and 4. Only the attestation shows who built it and from which commit.

To find a digest:

- **The newest build:** the newest `createdAt` in `gh release view cloud-replica-builds --repo aidenlx/zotlit-repo --json assets`.
- **A commit of `next`:** the summary of the run of `cloud-replica-build.yml` on that commit.
