# Reuse pass

The reviewer of this pass finds code that builds again what an established solution gives. The standard is [Provided capabilities](../../../policies/provided-capabilities.md).

## Brief

Paste this brief in full:

> Find code in the diff that builds again what an established solution already gives. For each changed workspace, run the discovery of `policies/provided-capabilities.md` (Find what Effect provides), then check the concept of each new helper, parser, polyfill, detection, server or protocol against its sources in order, and then (d) a pattern or module that the repo already has for the same need. Flag runtime detection by user agent: the web pattern is feature detection, and a platform branch reads Obsidian's `Platform`. Report each finding as one finding line with the axis `Reuse`, and name the library, API or module to use, with its licence for a new dependency. For a hand-written capability that a source of that policy provides, name the module or API and quote the commit or ticket line that gives the measured reason and the maintainer's agreement, or report that none is recorded. Every Reuse finding is a `Nit`; its outcome follows the Outcome rule of the finding lines. Under 400 words.
