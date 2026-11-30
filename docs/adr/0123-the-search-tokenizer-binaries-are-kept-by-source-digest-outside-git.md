---
status: accepted
---

# The Search Tokenizer binaries are kept by source digest outside git, and CI moves them

Supersedes in part [ADR 0101](0101-managed-binaries-ship-in-the-resource-pack.md) (the pins of the Search Tokenizer and SQLite engine entries in the pack's manifest).

## Context

The six desktop libraries of the Search Tokenizer and the SQLite engine were files in git. CI built them from the tree. Then a person or an agent downloaded the artifact of that run, took it into the tree with a command, and committed the bytes, a record of their origin and the pins of their Pack Entries. So:

- A change of the tokenizer source needed two CI rounds and a manual take between them.
- Until the take, every TypeScript test ran against the old binaries. Only the release check found the difference, after the land.
- Each take added about 2.0 MB to the history of the repository.
- Three records held one fact: the record of origin, the pins of the Pack Entries and the hashes that ZotLit accepts. Each one could be stale.

The binaries are a pure function of their build inputs, and the source digest (`packages/search-tokenizer/scripts/source-digest.ts`) already names those inputs, the build workflow included.

## Decision

- **The Tokenizer Build is the unit.** The seven binaries of one source digest, the SHA-256 of each, the digest, and the CI run and revision that built them. A consumer uses all of it or none of it.
- **One store, keyed by source digest.** The release `tokenizer-builds` of the source repository holds one asset for each digest, `search-tokenizer-<digest>.tar.gz`. An asset is written once and never replaced. A reader needs no credential.
- **Runs on main are the only writers.** The first job of the Record PR, release, nightly and Windows local-search workflows asks the store for the build of the tree and calls the build only when the store has none. The store job is one called workflow, `tokenizer-store.yml`, in the release and nightly workflows. It runs only for a run on `refs/heads/main` that a pull request did not start, checks out nothing, runs only the pinned actions and the inline steps of its workflow definition, alone holds the write permission, checks the artifact against its `SHA256SUMS` and digest, attests the asset and uploads it.
- **A pull request carries its build in its own run.** For a digest that the store lacks, the Record PR shards and the Windows test download the artifact `search-tokenizer-libraries` of the build in their run. `tokenizer-build.ts` takes it from the folder that `ZOTLIT_TOKENIZER_ARTIFACT` names, with the checks of a stored asset, and places it as a CI build.
- **The release verifies the origin of its build.** In `pnpm verify --release`, `apps/resources/scripts/tokenizer-release.ts` runs `gh attestation verify` on the stored asset of the tree's digest with the signer workflow `tokenizer-store.yml` and the source ref `refs/heads/main`, and requires the `SHA256SUMS` of the folder to equal those of the asset.
- **The tree holds source only.** `packages/search-tokenizer/scripts/tokenizer-build.ts` gets the build of the tree's digest into `packages/search-tokenizer/libraries/`, which git ignores, checks each SHA-256, and keeps a copy for each digest outside the worktree. The bootstrap and each task that reads the binaries call it. Consumers read the binaries through the same exports as before.
- **One record of the hashes.** `packPins` gives the pins of the pack: the Pandoc Engine from the manifest, the seven tokenizer entries from the Tokenizer Build. The pack build, the bundle check and the ZotLit build use it.
- **A local build for a digest that the store lacks.** It holds the library of the host only and is marked local. The builds and tests take it on every machine, the release check refuses it, and the mark is an input of each task that reads the binaries.

## Considered options

- **The binaries in git, with a manual or a scripted take.** It keeps the two CI rounds, the tests against stale binaries until the take, the growth of the history and the three records. A script makes the take faster, not unnecessary.
- **An npm package of the binaries, as the Pandoc Engine comes.** Standard tools and a version for each set. But a tokenizer change and the TypeScript change that depends on it then need two lands: one to publish the package and one to use it.

## Consequences

- A developer sees one CI round for a tokenizer change and no native build for a change that leaves the source digest as it is.
- A new digest reaches the store with the first run on main that builds it. Until then, each run of a pull request with that digest builds it again.
- The first use of a digest on a machine needs the network. Later uses, in any worktree, come from the local copy.
- The version that a tokenizer Pack Entry records is the version of the Resource Pack that carries it, so a release must raise the pack version when its Tokenizer Build changed. In `pnpm verify --release`, `apps/resources/scripts/tokenizer-release.ts` refuses a tree whose source digest differs from the one at the tag `resources-<version>`.
- Pack versions now reach the reader's version rule, so the reader orders a pre-release before its release (`1.0.0-beta.1` before `1.0.0`). The states and their messages do not change.
- The store holds the builds of the digests that reached main.
- [ADR 0082](0082-upstream-copies-are-committed-files.md) stands for copies of upstream source, which a person reviews as a diff. A Tokenizer Build is derived bytes, which no diff can review.
