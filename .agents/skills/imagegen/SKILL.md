---
name: imagegen
description: Generate or edit raster images (illustration, photo, icon, texture, hero image, mockup, transparent cutout) on the user's ChatGPT or Gemini subscription, through the Codex or Antigravity (agy) CLI. Use when a task needs an AI-made bitmap or an AI edit of an existing image. Build vector art, diagrams and code-native visuals directly instead.
---

# Image generation on a subscription

Claude writes a **brief**, hands it to one CLI, then **accepts** the file. Each CLI carries its own image know-how: Codex loads its bundled `imagegen` skill and calls its `image_gen` tool; agy hands the request to its `image-generator` subagent, which writes the image prompt and retries up to three times. The run bills the CLI's login (ChatGPT or Google plan), never an API key.

## 1. Pick the backend

| Request | Backend |
| --- | --- |
| ChatGPT named, or no backend named | Codex |
| Gemini, Google, Antigravity or Nano Banana named | agy |
| Transparent background | Codex, which writes real alpha. When the user names Gemini: agy with a chroma-key background, cut out in step 4 |

Codex writes PNG and agy writes JPEG. Both follow the aspect ratio the brief asks for, at their own pixel size (about 1–1.7 megapixels); an edit keeps the input's aspect ratio. Get exact pixels with the crop in step 4.

## 2. Write the brief

Give each asset a brief folder away from the deliverable: the repository's scratch folder (`.scratch/imagegen/<asset>/`) or the session scratchpad. Create it, and the save folder, then write `BRIEF.md` in the brief folder.

Pick the **save target** first. When step 4 only checks the file, the CLI saves the deliverable itself: the output folder and the final name. When step 4 crops, converts or cuts out the image, the CLI saves a source, `<name>-src`, in the brief folder, and step 4 writes the deliverable from it. A path the user names wins; otherwise keep existing files and write a versioned sibling (`hero-v2.png`).

```markdown
Use your image tool to <generate | edit> one image. The image tool draws every pixel; shell commands, scripts and SVG are no substitute.

Use case: <slug>  Subject: …  Style: …  Composition: …
Aspect: <ratio in words and digits, e.g. "16:9 widescreen">
Text (verbatim): "…"  Constraints: …  Avoid: …

Input image: <absolute path>, role: <edit target | style reference>. Change only <X>; keep <Y> unchanged.

Save the result as <absolute save folder>/<name>.<png for Codex | jpg for agy>.
Reply with: the image tool or subagent you called, the path where it saved its output, the path you saved, and `file` output for that path.
```

Drop the input line for a new image. For a matching set, one brief can share one style block and ask for each image in turn, with the earlier images as style references; in step 5, check the set side by side. Shape the spec with Codex's `~/.codex/skills/.system/imagegen/references/prompting.md` and copy a recipe from `sample-prompts.md` beside it when one fits. Repeat an edit's invariants in every round. For a transparent image on Gemini, ask for a perfectly flat #00FF00 background, no shadow, and no green in the subject.

## 3. Run it

Run in the save folder (the brief folder when the CLI saves a source): Codex writes only inside `-C`, and agy saves relative to its working folder. An input image elsewhere works by its absolute path. A run takes 40–90 s; run it in the foreground with a 10-minute timeout. Quote each path you put in place of a `<placeholder>`.

**Codex** (ChatGPT):

```bash
codex exec --skip-git-repo-check --approve-for-me -C <save folder> -c model_reasoning_effort='"low"' --ephemeral --color never -o <brief folder>/last.md "Read <brief folder>/BRIEF.md and carry it out exactly." < /dev/null > <brief folder>/log.txt 2>&1
```

`--skip-git-repo-check` lets Codex run outside a git repository ("Not inside a trusted directory" without it). Its reply is `last.md`.

**agy** (Gemini):

```bash
cd <save folder> && agy -p "Read <brief folder>/BRIEF.md and carry it out exactly." --model gemini-4-neon-low --output-format json --print-timeout 8m < /dev/null > <brief folder>/result.json 2> <brief folder>/agy-log.txt
jq -r '.status, .response, (.denied_actions // empty | tostring)' <brief folder>/result.json
```

The `low` driver is enough: the image model, not the driver, sets the quality. `denied_actions` names a tool agy refused.

agy reports a spent image quota as exit 0 and `SUCCESS`, with `ResourceExhausted` and the reset time only in `.response`: run `rg -i 'quota|ResourceExhausted' <brief folder>/result.json`. When Codex exits non-zero or writes no `last.md`, read the end of `log.txt`. For a usage limit, tell the user the reset time and offer the other backend; when the user ruled that backend out, stop there.

## 4. Accept the result

The checks use `<skill dir>/img.py` (`img.py` below), which runs itself through uv. The image is done when every check holds:

1. **Provenance.** The reply names a source under `~/.codex/generated_images/` (Codex) or `~/.gemini/antigravity-cli/brain/` (agy), and `cmp <source> <saved file>` matches. With no such source, the agent drew the image with code: run the brief again.
2. **Type.** `img.py info <file>` shows the format of the extension. To change it: `img.py convert <in> <out>`.
3. **Size**, when the task names exact pixels. Cover-crop the source: `img.py fit <src> <out> <W> <H>`.
4. **Transparency**, when asked. Cut a chroma-key source first:
   `uv run --quiet --with pillow python3 -I ~/.codex/skills/.system/imagegen/scripts/remove_chroma_key.py --input <src> --out <out>.png --auto-key border --soft-matte --despill`
   `img.py info <out>` passes with mode `RGBA`, corner alpha 0 and a clear alpha-0 share. Make a preview on a contrasting colour for step 5: `img.py preview <out> <brief folder>/preview.png`.
5. **Look.** Read the image (the preview, for a transparent one) and check it against the brief: subject, composition, verbatim text, every avoid item. Check an edit side by side with its input: a visible change outside the asked change is a miss. For a miss, change one thing in the brief and run again.

Report each final path, the backend, and the final spec. The CLI's own copy stays under its source folder.
