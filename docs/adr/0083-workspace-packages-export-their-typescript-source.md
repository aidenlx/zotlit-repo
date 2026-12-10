# Workspace packages export their TypeScript source

Each workspace package exports its committed or generated files, mostly TypeScript source, and tsc, Vite, Vitest, oxlint, knip and Node resolve the same file. No package is published to npm as it is, the apps bundle with Vite, and Node strips the types of the repository scripts, so a `dist` for each package gave only a build before the first check of a new worktree, and type checks against a stale build. The vendored pdf.js build (`@zotlit/pdfjs`) is the exception, because its type declarations are files of their own.

## Consequences

- Package-internal aliases are `#` subpath imports in `package.json#imports`, never TypeScript `paths`, because a consumer type-checks the package source under its own tsconfig.
- Source that Node reaches uses no bundler-only import (`?raw`).
- A package keeps a build script only for an artifact that is not TypeScript resolution, as a `generate` or `generate:*` Turbo task with declared `inputs` and `outputs`. The Search Tokenizer's `libraries` task is the exception: it gets its Tokenizer Build and declares `inputs` only.
- An error in package source shows in the type check of each consumer, under that consumer's `lib` and `types`. A consumer whose environment differs, such as the Zotero sandbox or the docs program with the Cloudflare Workers types, adds the libs that the source needs, or the shared code keeps to the common subset. A consumer also includes the ambient declarations of the packages that read build constants or raw assets, and an isolated program includes the modules that register host types through module augmentation.
- An app bundler compiles the dependencies of the packages, so dependency code that reads its own URL can need a transform in the build of the app.
