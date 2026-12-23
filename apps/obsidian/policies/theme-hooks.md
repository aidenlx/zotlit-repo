# Theme hooks

- Declare public theme hooks in the shared registry; name stable semantic roles and states with the `zt-` prefix.
- Reuse one hook across Source mode, Live Preview, and Reading view when its meaning is the same. Promise class meaning and activation; keep DOM shape and native classes private.
- A DOM-output test that [UI testing](../../../policies/ui-testing.md) allows can assert that a surface applies its `themeHook`.
