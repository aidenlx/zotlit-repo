# Slop patterns

The catalog slop-check flags. Codes are stable and shared with `slop-grep.sh`. Each entry: what to flag, and the affirmative **fix direction** (a replacement, not a prohibition).

Synthesized from the [slop-check gist](https://gist.github.com/archvalmiki/1aecb1b1be01f0ae77ce95e7a13aa449), the Wikipedia "Signs of AI writing" humanizer catalog, and [no-ai-slop](https://github.com/petergyang/no-ai-slop).

## Surface patterns (single line — script-catchable)

`S01`–`S13` are what `slop-grep.sh` emits. Triage each against context; the scanner over-counts.

- **S01 · Em dash, en dash, double hyphen** — `—`, `–`, ` -- ` used as a separator. The single most reliable AI tell. Fix: → rephrase the whole sentence so no separator is needed. Don't just swap in a period, comma, colon, or parentheses in the dash's slot: the surrounding clause structure is usually what reads as AI-shaped, not the punctuation mark alone.
- **S02 · Curly quotes** — `" " ' '` where straight quotes belong. Fix: → straight quotes `" '`.
- **S03 · Negative parallelism / binary contrast** — "not just X, it's Y", "not only… but…", "the question isn't X, it's Y", "this is not X. It's Y", and clipped tailing negations tacked on a sentence ("no guessing", "no wasted motion"). Fix: → state Y directly as a real clause; drop the contrast scaffold.
- **S04 · Hook transition / throat-clearing** — "Here's the thing", "Here's where it gets interesting", "Here's the kicker", "Let me be clear", "I'll be honest", "The uncomfortable truth is". Fix: → cut it; start the next point directly.
- **S05 · Recap conclusion** — "In summary", "In conclusion", "Overall,", "At the end of the day", "Ultimately,", "When all is said and done". Fix: → cut, or end on the last real point.
- **S06 · Applause / soft-ban phrases** — "real power", "key insight", "the irony", "hard truth", "let that sink in", "make no mistake", "game-changing", "this is huge", "this changes everything", "needle-moving". Fix: → the plain claim underneath, or delete.
- **S07 · AI vocabulary** — delve, tapestry, testament, underscore, boasts, nestled, vibrant, seamless, robust, leverage, intricate, showcase, foster, pivotal, landscape (abstract), facilitate, empower, streamline, cutting-edge, paradigm shift, realm, beacon, multifaceted, meticulous, paramount, transformative, elevate, embark, supercharge, harness, ever-evolving. These co-occur. Fix: → the plain word, or delete.
- **S08 · Promotional opener** — "In today's fast-paced world…", "nestled in the heart of…", "stands as a…", "serves as a…", "in the age of…", "in the world of…". Fix: → lead with the concrete fact.
- **S09 · Collaborative artifact** — chat residue pasted as content: "I hope this helps", "Let me know if…", "Would you like me to…", "Great question", "You're absolutely right", "Certainly!". Fix: → delete.
- **S10 · Knowledge-cutoff & gap-filling** — "as of my last training", "while specific details are limited…", and stock filler for people it can't source ("maintains a low profile", "keeps personal details private"). Fix: → say what isn't known, or cut the sentence; don't dress a guess as fact.
- **S11 · Filler & hedging** — "in order to", "due to the fact that", "at this point in time", "has the ability to", "it is important to note", "it's worth noting", "could potentially possibly", "when it comes to", "at its core", "the reality is", "the truth is", "in terms of", "with regard to", "going forward", "in this article", "let's dive in". Fix: → the short form ("to", "because", "now", "can", cut the throat-clearing).
- **S12 · Often-empty adverbs** — just, literally, honestly, simply, actually, truly, fundamentally, importantly, crucially, inherently, inevitably. Fix: → cut when the adverb adds nothing; keep when it carries emphasis, uncertainty, contrast, or spoken rhythm.
- **S13 · Faux-insight setup** — "This is the part most people skip", "What most people get wrong", "Here's what nobody tells you", "The part everyone misses". Fix: → cut the setup; make the claim stand on its own.

## Structural patterns (whole-doc — contextual pass only)

`T01`–`T19` are invisible to a line scanner. Walk every one against the doc.

- **T01 · Applause line** — a short punchy declarative acting as emotional punctuation ("Structure matters." "That's where meaning lives."). Test: could it stand alone as a LinkedIn post? Fix: → fold into the surrounding argument, or cut.
- **T02 · Dramatic one-sentence paragraph** — a lone sentence set off for effect. Fix: → rejoin its paragraph unless the doc's overall rhythm genuinely earns the break.
- **T03 · McKinsey paragraph** — build-up, reveal, punchline. Fix: → state the point first, then support; kill the reveal.
- **T04 · Rule of three** — ideas forced into triads to feel comprehensive ("innovation, inspiration, and insight"). Fix: → keep the items that carry weight; two or four is fine.
- **T05 · Superficial -ing analysis** — trailing participle clauses adding fake depth ("…, reflecting the community's deep connection to the land"). Fix: → cut the clause, or make it a real, sourced claim.
- **T06 · Copula avoidance / fake-strong verbs** — "serves as", "stands as", "boasts", "features" where "is" / "has" is meant. Prefer "is" and "has" when they are clearer than the inflated verb. Fix: → is / has.
- **T07 · Symmetric sections** — every section the same length and arc. Fix: → let real content set length; merge thin ones, expand dense ones.
- **T08 · Uniform sentence rhythm** — every sentence the same length and shape. Repeated sentence shapes, identical paragraph structures, stacked punchy fragments. Fix: → vary it; mix short and long.
- **T09 · Template paragraphs** — every paragraph running topic-sentence → evidence → conclusion. Fix: → break the template; let some paragraphs open mid-thought and end without landing.
- **T10 · Undue significance** — "marks a pivotal moment", "reflects a broader shift", "leaves an indelible mark", "setting the stage for", "stands as a testament", "solidifies its position", "underscores its significance", "plays a vital role". Fix: → state what happened; drop the significance gloss.
- **T11 · Vague attribution** — "experts argue", "observers have cited", "industry reports", "several sources", "many argue", "widely regarded as", "studies show" (with none named). Fix: → name the specific source, or cut the claim.
- **T12 · Mechanical formatting** — inline-header vertical lists (`**Header:** …`), boldface sprinkled for emphasis, emoji-decorated bullets, Title Case In Headings, emoji in headings, headers over two-sentence sections, bullet lists where prose reads better. Fix: → prose, or plain sentence-case.
- **T13 · False range** — "from X to Y" where X and Y aren't points on one scale ("from the Big Bang to dark matter"). Fix: → just list the items.
- **T14 · Elegant variation / synonym cycling** — cycling synonyms for one referent (protagonist / hero / central figure / the man). If the clear word is right, repeat it. "The agent reviews the draft. The assistant scores the piece. The tool suggests fixes" → "The agent reviews the draft, scores it, and suggests fixes." Fix: → repeat the plain word.
- **T15 · Colon reveal** — a noun phrase, a colon, then a lowercase dramatic reveal: "The detail that makes it work: a separate agent grades it." "The best part: it learns." Fix: → rewrite as a plain sentence. Use colons for lists, labels, and quotes, not fake drama.
- **T16 · Negative listing** — "Not a X. Not a Y. A Z." or any sequence of negations that build to a positive. Fix: → just say Z.
- **T17 · Dramatic fragmentation** — "X. And Y. And Z." or "That's it. That's the whole thing." Sentence fragments stacked for rhythmic effect. Fix: → use complete sentences.
- **T18 · Rhetorical setup** — "What if I told you…", "Think about it:", "Plot twist:", self-answered "Question? Answer." pairs. Fix: → drop the setup and make the point.
- **T19 · Fake-profound kicker** — a final "deep" line that turns the point into a cute metaphor, aphorism, or mic-drop sentence. Fix: → delete it; end on the last concrete sentence already in the draft.

## Failure modes (agent drift — diagnostic, not banned strings)

Patterns the agent slips into while running the check or writing generally. Categories to self-diagnose against, not phrases to grep.

- **F01 · Sycophantic mirroring** — echoing the user's framing and enthusiasm back instead of assessing the text.
- **F02 · Completion bias** — wrapping up with a neat conclusion instead of stopping when the content stops.
- **F03 · Shallow shortening** — answering "this is sloppy" by saying the same thing in fewer words instead of rethinking it.
- **F04 · Mechanical rule-reading** — opening this catalog but not applying it line by line (reading ≠ checking).

## Why structure over words

- **Weight structural flags (`T`) heavily.** Slop is encoded structurally, not just lexically: swap every flagged word and the paragraph rhythm and rhetorical moves still read as AI. (Paech et al., *Antislop*, ICLR 2026.)
- **A voice-samples file beats tone words.** Few-shot examples of the author's own writing match voice far better than an adjective like "casual", which models inflate into "delightful journey". This is why the optional **ground truth** comparison exists. (NN/g, 2024.)
- **Don't trust detectors.** State-of-the-art detectors fail against paraphrased text and disproportionately false-flag non-native and neurodivergent writers. Check against these rules and the author's voice, never a detection score. (PADBen, 2025.)
