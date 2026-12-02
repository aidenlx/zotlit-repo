# Workbench guidance lives in the CLI; the Agent Skill stays thin

The first Template Workbench skill ([#563](https://github.com/aidenlx/zotlit/issues/563)) was a 294-line document carrying flag
tables, value lists, and a nine-row diagnostics table — tooling facts that
drift from the code, held honest only by a generated digest and a CI staleness
check. We decided the plugin itself is the home of every tooling fact: command
help and the tiered Workbench Guide command (`zotlit:template-guide`, default
quickstart plus `topic=` sections) draw their value lists from the same
canonical registries the handlers use, and each diagnostic envelope carries a
literal-English recovery `hint`, so corrective guidance arrives at the moment
of failure at zero standing context cost. The skill at
`skills/zotlit-template/SKILL.md` is thin hand-authored process, policy, and
safety with pointers into the CLI — its tooling facts are command and guide
topic names and the CLI Contract version, and it tells the agent to read the
live guide again when the version differs.

Distribution is dual-channel. The `skills` CLI discovers
`skills/<name>/SKILL.md` directly from the GitHub repo. The docs site serves
the well-known Agent Skills index and a commit-addressed archive as static
assets emitted at docs build time (`agentSkillAssets`). Each build constructs
a deterministic archive from the checked-out skill files, pins its `url` to the
build's commit SHA, and publishes that archive alongside `index.json`, whose
mandatory sha256 `digest` covers the same archive bytes. The archive contains
the portable `SKILL.md` and product metadata such as `agents/openai.yaml`.

## Consequences

- Guide and hint edits ship with a plugin release; skill edits reach the git
  channel immediately and the well-known channel on the next site release
  (Pre-release Docs on the next push to `main`), which moves the pin.
- Guide output, diagnostic prose, and command and flag descriptions are
  literal English, the agent-facing machine surface
  ([CLI text policy](../../apps/obsidian/policies/cli-text.md)).
- A domain install needs the scheme (`npx skills add
  https://zotlit.aidenlx.site`); the skills CLI parses a bare domain as a git
  source.
