# Runtime values and state classes

A value the build cannot see — a colour Zotero stored, a measured width — has no class of its own. Keep the declaration in the class list and let `style` carry the datum:

```tsx
<blockquote
  className="zt:border-l-2 zt:border-l-(--zt-annot-color)"
  style={{ "--zt-annot-color": annot.color } as React.CSSProperties}
/>
```

A finite state is an attribute rather than a value, so every class it can take is one the build already generated:

```tsx
// Present or absent — `zt:data-selected:` matches presence, so pass `undefined`, not "false".
<div data-selected={selected ? "" : undefined} className="zt:data-selected:border-primary" />
```

A state a descendant styles against travels by selector, so the child reads the ancestor instead of taking a prop:

```tsx
<div className="zt:group" data-selected="">
  <div className="zt:opacity-70 zt:group-hover:opacity-100 zt:group-data-selected:opacity-100" />
</div>
```

The check: `style` holds `--zt-*` keys only. A CSS property name there means the declaration left the class list, where the theme's tokens, the variants, and `cn()` can no longer reach it.
