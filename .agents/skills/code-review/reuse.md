# Reuse pass

The reviewer of this pass finds code that builds again what an established solution gives. The standard is [Provided capabilities](../../../policies/provided-capabilities.md): the installed Effect first, then the host platform API, then a maintained library of the workspace.

## Brief

Paste this brief in full:

> Find code in the diff that builds again what an established solution already gives. For each changed workspace, run the discovery of `policies/provided-capabilities.md` (Find what Effect provides): list the export groups of its installed `effect`, then search `dist/**/*.d.ts` for the concept of each new helper, parser, polyfill, detection, server or protocol. Check each one against: (a) a module of the installed Effect; (b) the host's platform API (Obsidian's `Platform` and the `obsidian` module, web platform APIs); (c) a maintained npm library, preferably one already in `pnpm-workspace.yaml` or the lockfile (for example core-js, temporal-polyfill and urlpattern-polyfill for language and web APIs); (d) a pattern or module that the repo already has for the same need. Flag runtime detection by user agent: the web pattern is feature detection, and a platform branch reads Obsidian's `Platform`. Report each finding as one finding line with the axis `Reuse`, and name the library, API or module to use, with its licence for a new dependency. For a hand-written capability that the installed Effect provides, name the Effect module and quote the commit or ticket line that gives the measured reason and the maintainer's agreement, or report that none is recorded. Every Reuse finding is a `Nit`; its outcome follows the Outcome rule of the finding lines. Under 400 words.
