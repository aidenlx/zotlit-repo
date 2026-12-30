---
version: alpha
name: ZotLit Journal
description: Warm paper ground, near-black ink and a deep-orange accent for the ZotLit websites.
omitted:
  - section: spacing
    reason: Tailwind's default spacing scale is the spacing system.
colors:
  background: "#f7f5f0"
  foreground: "#1b2029"
  card: "#ffffff"
  border: "#e3dfd6"
  muted: "#f0ede6"
  muted-foreground: "#5f6672"
  accent: "#fbf1e6"
  primary: "#b9461a"
  primary-foreground: "#ffffff"
  ring: "#e8622c"
  check: "#1f5c39"
  check-bg: "#e9f3ec"
  check-label: "#2f7d4f"
  online: "#25864a"
  dark-background: "#121418"
  dark-foreground: "#e9e6df"
  dark-card: "#1b1e24"
  dark-border: "#2d3037"
  dark-muted: "#23262d"
  dark-muted-foreground: "#9b978f"
  dark-accent: "#2a221d"
  dark-primary: "#f0793f"
  dark-primary-foreground: "#121418"
  dark-ring: "#f0793f"
  dark-check: "#7cc79a"
  dark-check-bg: "#17261d"
  dark-check-label: "#7cc79a"
  dark-online: "#5cc27f"
typography:
  display:
    fontSize: 2.625rem
    lineHeight: 1.15
    letterSpacing: -0.02em
  title:
    fontSize: 1.875rem
    lineHeight: 1.2
  reading:
    fontSize: 1.0625rem
    lineHeight: 1.55
  meta:
    fontSize: 0.9375rem
    lineHeight: 1.45
  label-lg:
    fontSize: 0.8125rem
    letterSpacing: 0.1em
  label:
    fontSize: 0.75rem
    letterSpacing: 0.1em
  label-sm:
    fontSize: 0.6875rem
    letterSpacing: 0.1em
  wordmark:
    fontSize: 1.25rem
    letterSpacing: -0.01em
  han-title:
    fontSize: 1.875rem
    lineHeight: 1.3
  han-reading:
    fontSize: 1rem
    lineHeight: 1.75
rounded:
  control: 0.625rem
  card: 0.875rem
components:
  page:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
  page-muted-text:
    backgroundColor: "{colors.background}"
    textColor: "{colors.muted-foreground}"
  page-link:
    backgroundColor: "{colors.background}"
    textColor: "{colors.primary}"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.card}"
  quiet-fill:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.muted-foreground}"
  warm-tint:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.foreground}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.meta}"
    rounded: "{rounded.control}"
    height: 2.75rem
  button-secondary:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.meta}"
    rounded: "{rounded.control}"
    height: 2.75rem
  check-panel:
    backgroundColor: "{colors.check-bg}"
    textColor: "{colors.check}"
  done-label:
    backgroundColor: "{colors.background}"
    textColor: "{colors.check-label}"
  hairline:
    backgroundColor: "{colors.border}"
  online-dot:
    backgroundColor: "{colors.card}"
    textColor: "{colors.online}"
  accent-rule:
    backgroundColor: "{colors.ring}"
  page-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-foreground}"
  page-muted-text-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-muted-foreground}"
  page-link-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-primary}"
  card-dark:
    backgroundColor: "{colors.dark-card}"
    textColor: "{colors.dark-foreground}"
  quiet-fill-dark:
    backgroundColor: "{colors.dark-muted}"
    textColor: "{colors.dark-muted-foreground}"
  warm-tint-dark:
    backgroundColor: "{colors.dark-accent}"
    textColor: "{colors.dark-foreground}"
  button-primary-dark:
    backgroundColor: "{colors.dark-primary}"
    textColor: "{colors.dark-primary-foreground}"
  check-panel-dark:
    backgroundColor: "{colors.dark-check-bg}"
    textColor: "{colors.dark-check}"
  done-label-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-check-label}"
  hairline-dark:
    backgroundColor: "{colors.dark-border}"
  online-dot-dark:
    backgroundColor: "{colors.dark-card}"
    textColor: "{colors.dark-online}"
  accent-rule-dark:
    backgroundColor: "{colors.dark-ring}"
---

# ZotLit websites: the Journal design

This file is the design source of zotlit.com and the account website. The front
matter holds the tokens, and the build of `@zotlit/brand` generates
`design-tokens.css` from it. The prose holds the intent and the rules. In the
repository of each website, `registry.json` lists the components, and the lint
(`oxlint.config.ts`) holds a change to the kit. `logo.tsx` of this package draws
the logo and the wordmark as
[the brand specification](https://github.com/aidenlx/zotlit-repo/blob/next/docs/brand.md)
describes them. The UI that the plugin draws inside Obsidian has its own source,
[the Obsidian kit design](https://github.com/aidenlx/zotlit-repo/blob/next/packages/obsidian-kit/DESIGN.md).

## Overview

A printed academic journal: warm paper ground, near-black ink, one deep-orange
accent. One token system drives every surface: the landing, `/learn`, the
docs, the changelog, the blog and the account website. Readers are researchers
with little programming knowledge, so each surface is composed around the
reader's task.
Editorial pages lead with content; a lesson gives its space to the one step
the reader is doing.

1. **Printed-journal calm.** Serif display, sans text, mono apparatus labels;
   figure-and-caption conventions; generous space; one focal point per screen.
2. **Show the work.** A feature appears working, in a recording of the real
   app or a web replica of it, on real-looking research data. Prose stays to a
   heading, one outcome line and a caption.
3. **Shadows for elevation, hairlines for structure.**
4. **Quiet motion.** Short state changes, at most one loop in view at a time,
   and a still final state under reduced motion.
5. **Readable colour.** Text passes 4.5:1 on every surface in both schemes.

## Colors

Colours are roles. `src/styles.css` of each website gives each role to the
Fumadocs token of the same name (`--color-fd-<name>`), so Fumadocs' own
components take the theme. A `dark-<name>` token is the value of `<name>` in the dark scheme;
classes name the role alone.

- **Ground** (`background`), **surface** (`card`), **ink** (`foreground`),
  **muted ink** (`muted-foreground`), **line** (`border`), **quiet fill**
  (`muted`) and **warm tint** (`accent`).
- **The accent text tone** (`primary`) carries accent text and accent fills
  that hold text, such as the primary button.
- **The bright accent** (`ring`) marks without speaking: focus rings, dots,
  rules, large numerals. It is below 4.5:1 on the light ground.
- **Done** (`check`, `check-bg`, `check-label`) marks a finished step, always
  with a check mark beside the colour.
- **Online** (`online`) marks live presence, as the dot beside a count of
  people online, always with the count in words.
- **The highlighter** (Zotero yellow, the `highlighter` utility) marks at most
  one phrase per page.
- **Zotero annotation colours and Obsidian's purple** appear only inside app
  replicas and recordings, where they mean what they mean in the apps.
- **The brand inks** belong to the mark and the wordmark; the theme leaves
  them alone.

Each text and surface pair that the site uses is a `components` entry in the
front matter, so the contrast check covers it. Add the pair when you add a
colour.

## Typography

Four faces, four roles:

| Face              | Role                                                                   |
| ----------------- | ---------------------------------------------------------------------- |
| **Gelasio** serif | Content and display: headings, titles, ledes, captions, quotes         |
| **Inter** sans    | Prose body and chrome: running text, sidebar, TOC, buttons, search     |
| **IBM Plex Mono** | The Machine voice: code, version chips, counting numerals, every label |
| **Archivo**       | The wordmark only                                                      |

The type tokens add the sizes that Tailwind's scale lacks: `display` for a
page's one headline, `title` for section headings, `reading` for lesson
text, `meta` for secondary text and controls, and three `label` sizes.
Every other size is a step of Tailwind's scale.

- Display headings take the serif at weight 500; ledes and standfirsts take
  the serif italic.
- Serif is opt-in per editorial surface. Shared chrome stays sans and mono,
  and a prose body stays sans inside a serif surface.
- Numerals in tables, counters and step numbers are tabular.
- Marks come from Lucide or text-presentation glyphs.

### Simplified Chinese

A Chinese page gives each role a Chinese face in the same voice: LXGW WenKai
GB Screen for the serif, Noto Sans SC for the sans and behind the mono. The
Latin face stays first in each stack, so Latin words, numerals and code keep
their faces.

- Text is upright: an italic run sets upright as a whole, `<em>` takes
  emphasis dots and `<strong>` takes bold. Bibliographic `<i>` keeps its
  italic.
- Leading is looser than Latin (`han-title`, `han-reading`) and tracking
  is zero.
- Headings break between words and end without a full stop.
- Quotes, dashes and ellipses use Chinese punctuation glyphs.

## Layout

The page scrolls as one document in a centred column. Sections sit apart by
generous vertical space and a hairline, and each screen has one focal point.
Spacing uses Tailwind's scale. Widths, grids and positions belong to each
surface, so layout values are free; type, colour, radius and shadow come from
the tokens. The landing page changes its layout with the window width in CSS,
with breakpoint variants, so the first client render matches the prerendered
page.

## Elevation & Depth

- **Shadow ring.** A raised surface (card, recording frame, secondary button)
  takes `shadow-ring` over a transparent 1px border, so forced-colors mode
  still draws an edge. `shadow-ring-hover` answers a pointer.
- **Hairlines.** Section rules, dividers and table rows use `border-fd-border`.
- **Focus.** Every control shows a 2px outline on keyboard focus that keeps
  3:1 against the surface it sits on.

## Shapes

Small controls are tighter than cards and frames: `rounded-control` for a
button or a note, `rounded-card` for a card or a frame. Nested surfaces with
an even inset keep concentric radii. Round controls hold one icon; the
floating community button grows into a pill with a short label at the start
and the end of a page.

## Motion

Values follow the `interfaces:better-motion` skill.

- State changes are short ease-out transitions on the properties that change.
- Hover styling applies on hover-capable pointers only.
- **One loop at a time.** A recording or demo plays only while the reader is
  looking at it, and a loop that starts rests the one that played. A loop the
  reader paused keeps its turn while in view. Every loop longer than five
  seconds has a visible pause control.
- The page scrolls as a document, with no scroll-linked movement. The
  floating community button changes between discrete states by reading
  position, each change a short transition.
- Reduced motion shows the final frame or the poster; the prerendered page
  shows the same final state.

## Voice & Content Strategy

- **The label voice.** A label names a thing in a few words. It takes the
  `label-voice` utility: IBM Plex Mono, uppercase, wide tracking, and zero
  tracking in Chinese. Numerals that count or order take the mono face in
  normal case.
- **The layout explains first.** A label appears where position and grouping
  cannot say it. Screen readers get the name as `sr-only` text.
- **Sentences** stay in normal case and the sans voice, also in chrome:
  captions, tooltips, check lines, notices.
- **Copy** speaks of research outcomes in short, active sentences.

## Components

`registry.json` of a website lists every shared component with its file and its
purpose.

- **The kit** owns the look of each control. A call site names a variant and
  adds layout classes only; a new look is a new variant in the kit.
- **Buttons.** One leading action per view, filled (`primary`). The other
  action is the surface with the shadow ring (`secondary`).
- **Links.** Inline links are accent text with a quiet underline.
- **Replicas** draw other apps, so they take their sizes and colours from
  those apps and stand outside the token rules.
- **Fumadocs** components keep their shapes and take the theme through its
  tokens.

## Do's and Don'ts

- Do name a token or a kit variant for every type size, colour, radius and
  shadow. When the design needs a new one, add it to the front matter or the
  kit first.
- Do measure contrast for every new pair, in light and dark.
- Do show progress and state with a mark and text beside the colour.

## Illustration

A view explains before a paragraph does. Prefer a recording, a replica, a
before/after pair or a small table to prose.

- **Recordings** show the real app doing one thing and end on the result.
  Every recording plays in the one recording player, loaded on demand over a
  prerendered still.
- **Replicas** are small app windows built in HTML from ZotLit's own labels
  and Lucide icons, in a plain window frame of our own. Obsidian's stylesheet
  and window chrome stay out.
- **Words stay page text.** Captions and check lines are HTML beside the
  picture, so they translate, wrap and reach screen readers. Each picture has
  alt text that says what it shows.

## Surfaces

Each surface applies the same tokens with its own grammar.

- **Landing.** A headline on a desk of app replicas, each named by a strip of
  washi tape. Below it, each section is a heading with one short line, and
  each workflow step pairs a recording with one outcome line.
- **Learn.** A lesson is a checklist that the reader follows beside the real
  app, so the layout is drawn first for a 700px window. The outcome shows
  first. One step is open at a time, with its recording, its check line and
  its fix panel.
- **Docs.** Serif title and h1 to h3, serif italic for the description,
  blockquotes and figcaptions, sans for the body, and h4 as a label. Sidebar
  folder rows speak the label voice.
- **Changelog and blog.** A gutter holds the date and the version or byline in
  the label voice, then a serif title and a sans body.
- **Comments and social cards** restate the same tokens: Giscus in both
  schemes, and OG cards on the light ground with the brand mark in its own
  inks.
