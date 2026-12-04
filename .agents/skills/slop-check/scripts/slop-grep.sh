#!/usr/bin/env bash
# Deterministic surface-slop scanner for the slop-check skill.
# Emits one line per hit: LINE:CODE:SEVERITY:MATCHED_TEXT
# Over-counts on purpose — the caller triages false positives, this never drops them.
set -eu

file="${1:-}"
if [[ -z "$file" || ! -f "$file" ]]; then
  echo "usage: slop-grep.sh <file>" >&2
  exit 2
fi

# scan CODE SEVERITY PATTERN — rg does the matching; -o keeps only the offending text.
scan() {
  local code="$1" sev="$2" pat="$3"
  rg --no-config -noi "$pat" "$file" 2>/dev/null | while IFS=: read -r ln rest; do
    printf '%s:%s:%s:%s\n' "$ln" "$code" "$sev" "$rest"
  done || true
}

scan S01 high '—|–| -- '
scan S02 med  '[""'']'
scan S03 high "\b(isn'?t just|not just about|not only\b.*\bbut\b|it'?s not\b.*\bit'?s\b|the question isn'?t)"
scan S04 high "(here'?s (the thing|where it gets|the kicker|what)|let me be clear|i'?ll be honest|the uncomfortable truth)"
scan S05 med  "\b(in summary|in conclusion|overall,|at the end of the day|when all is said and done|ultimately,)"
scan S06 med  "(real power|key insight|the irony|hard truth|let that sink in|make no mistake|game.?chang|needle.?moving|this is huge|this changes everything)"
scan S07 low  "\b(delv(e|ing)|tapestry|testament|underscore[sd]?|boasts?|nestled|vibran(t|cy)|seamless(ly)?|robust|leverage[sd]?|intricat(e|ies)|showcas(e|es|ing)|foster(s|ing)?|pivotal|facilitat(e|es|ing)|empower(s|ing|ed)?|streamlin(e|es|ed|ing)|cutting.?edge|paradigm shift|realm|beacon|multifaceted|meticulous(ly)?|paramount|transformative|elevat(e|es|ing)|embark(s|ing|ed)?|supercharg(e|es|ed|ing)|harness(es|ing|ed)?|ever.?evolving)\b"
scan S08 med  "(in today'?s .{0,20}world|in the heart of|nestled (in|within)|stands as a|serves as a|in the age of|in the world of)"
scan S09 high "(i hope this helps|let me know if|would you like me to|want me to\b|great question|you'?re absolutely right|certainly!|of course!)"
scan S10 med  "(as of my (last|knowledge)|up to my last training|while specific details|maintains a low profile|keeps? personal details private)"
scan S11 low  "(in order to\b|due to the fact that|at this point in time|in the event that|has the ability to|it is important to note|it'?s worth noting|could potentially possibly|when it comes to|at its core|the reality is|the truth is|in terms of|with regard to|going forward|in this article|let'?s dive in)"
scan S12 low  "\b(literally|fundamentally|importantly|crucially|inherently|inevitably)\b"
scan S13 med  "(the part (most people|everyone) (skip|miss)|what most people get wrong|here'?s what nobody tells)"
