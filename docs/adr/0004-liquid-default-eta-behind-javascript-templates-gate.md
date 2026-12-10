# Liquid is the default template language; Eta lives behind the JavaScript Templates gate

Templates are shareable vault content, and under Eta every template is a full-privilege script (`new Function` at compile time): the pattern that Obsidian's review flags as dynamic code execution, and that the Obsidian team asked the Tasks plugin to turn off by default after a remote-code-execution report. So ZotLit renders templates with LiquidJS, an interpreter that compiles no code, by default, and keeps Eta templates and JavaScript frontmatter fields as a power-user tier behind one **JavaScript Templates** switch. The switch is off by default and stored per device, so a shared vault or synced settings cannot turn it on for a researcher who did not choose it.

## Considered Options

- **Handlebars or Nunjucks.** Rejected: both compile templates through `Function` at run time, so for templates loaded from the vault they are no safer than Eta.
- **Liquid only, with Eta removed.** Rejected: it removes the migration path of v1 power users and the ceiling for Templater-style customization.
- **A sandbox for Eta (SES, ShadowRealm, a wasm engine).** Deferred: heavy and easy to get wrong, and Obsidian may offer an official sandbox. A sandbox can come in later behind the same switch.
- **One frontmatter language for the whole field set, chosen by the switch.** Rejected: the switch is per device and the field settings sync, so one synced configuration would mean different things on different devices. Each field declares its language.
- **Fall back to a Liquid default, or skip a JavaScript field, while the switch is off.** Rejected: a note made from a template the researcher did not choose, or without configured frontmatter, is a silent substitution. ZotLit refuses and names the template or field.

## Consequences

- When a template name has a Liquid and an Eta file, the Liquid file wins, so the content of a note does not depend on the switch of the device that makes it.
- Both engines bind template data to `zt`, so one copied data path works in either language.
- Confirm before turning it on and apply turning it off immediately.
- The review flag stays: static analysis finds `new Function` in the bundle whatever the switch says. Off by default with disclosure is the accepted posture.
