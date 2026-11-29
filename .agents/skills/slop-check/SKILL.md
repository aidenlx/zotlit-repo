---
name: slop-check
description: Flag AI-slop patterns in a file as a line-by-line audit — em dashes, applause lines, hook transitions, McKinsey structure, uniform rhythm, AI vocabulary — and report them as a table without rewriting. Use whenever the user wants writing checked for AI slop or "AI-sounding" text, asks whether a draft reads as AI-generated, or wants a doc, README, or email audited before it ships.
argument-hint: [file]
allowed-tools: Read Glob Bash(bash scripts/slop-grep.sh *)
disallowed-tools: Edit Write
---

slop-check audits a file for AI **slop** and reports it. It never rewrites — the deliverable is a table of flags, and the human decides each fix.

Two passes, deterministic first. A script catches **surface** slop (tells visible in a single line); then you catch **structural** slop (patterns visible only across the whole doc). The script **over-counts** on purpose: false positives are surfaced and marked, never silently dropped, so its accuracy stays auditable.

The full pattern catalog — codes, what each flags, and the affirmative fix direction — lives in [references/patterns.md](references/patterns.md).

## Process

**1. Deterministic pass.** Run the surface scanner. Paths in this skill are relative to the skill's own directory (the folder holding this `SKILL.md`); resolve them against that folder when your working directory is elsewhere:

```
bash scripts/slop-grep.sh <file>
```

It emits one line per hit: `line:code:severity:matched_text`. Codes (`S01`–`S13`) map to the Surface section of `references/patterns.md`. Hold every emitted line for triage in step 3.

_Done when the script has run and its full output is in hand._

**2. Contextual pass.** Read `references/patterns.md` in full, then read the target file whole. Walk every pattern in the **Structural** section (`T01`–`T19`) against the doc — these are the ones the script cannot see: applause lines, dramatic one-sentence paragraphs, McKinsey build-reveal-punchline paragraphs, symmetric sections, uniform sentence rhythm, forced rule-of-three, superficial `-ing` analyses, copula avoidance, colon reveals, negative listings, dramatic fragmentation, rhetorical setups, fake-profound kickers. For each hit, record line, code, severity, and the matched text.

_Done when every structural pattern has been considered against the doc and each recorded present or absent — not "found a few."_

**3. False-positive triage.** Go through the script's surface hits. Keep the real ones; mark the rest `[FP]` with a one-clause reason. Every surface hit ends up kept or `[FP]`.

_Done when no surface hit is left untriaged._

**4. Voice comparison (only when samples are given).** If the user points you at a voice-samples file — their own writing, the **ground truth** for what "not slop" sounds like for them — compare the doc against it: any flagged pattern present in the doc but absent from the samples gets its severity bumped one level. When no samples are given, skip this step.

**5. Report.** Emit the deliverable below. State plainly that it is not pass/fail — the human decides what to fix.

## Deliverable

A table, one row per kept flag (surface and structural together), most severe first:

| line | code | sev | matched text | fix direction |
|------|------|-----|--------------|---------------|
| 12 | S01 | high | `promoted by institutions—not the people` | → rephrase: `Institutions promote this, not the people affected by it.` |
| 12 | T01 | high | `Structure matters.` | → fold into the surrounding argument or cut |

Then two short sections:

- **Structural notes** — whole-doc observations that don't pin to one line (uniform rhythm, symmetric sections, every paragraph running topic→evidence→conclusion).
- **False positives** — the `[FP]` rows with their one-clause reasons, kept visible so the scanner's accuracy stays auditable.

`fix direction` is the affirmative replacement drawn from `references/patterns.md` (→ split into two sentences, → name the specific source), not a rewrite of the whole passage. Do not rewrite the file.

**Severity:** `high` = near-certain tell (em dash, "not X, it's Y", applause line, chat residue); `med` = likely slop in most contexts; `low` = context-dependent, real writers do this too.

## Failure modes

While running the check — and while writing anything — watch your own drift against the **Failure modes** section (`F01`–`F04`) of `references/patterns.md`: sycophantic mirroring, completion bias, shallow shortening, and mechanical rule-reading (opening the catalog but not applying it line by line).
