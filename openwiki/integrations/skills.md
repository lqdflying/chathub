# Agent Skills

ChatHub skills are globally installed `SKILL.md` instruction bundles. Installed
skills appear in the composer. Each turn includes names and descriptions for
checked skills. Models that support tools can read instructions on demand and
propose changes for the user to review.

## Storage and service boundary

Installed skills are stored in the `userInstalledSkills` table. The table keeps
the identifier, display metadata, source, source type, and SHA-256 content hash
alongside the full instruction body. `SkillModel.query()` deliberately omits
the body; `findById()` and `resolveSkills()` are the full-content boundary.

The app-facing service is under `src/services/skill/`. The server router in
`src/server/routers/lambda/skill.ts` provides metadata listing, full lookup,
install, edit, uninstall, activation resolution, and optional registry search.
Edits keep the identifier and source metadata immutable, validate a canonical
`SKILL.md`, and update the description, instruction body, content hash, and
timestamp for the account-owned record.
Install-by-URL is HTTPS-only, rejects URL credentials, follows no redirects,
uses SSRF-safe fetching, and enforces a 128 KiB body limit. GitHub repository,
blob, and tree URLs are normalized to raw content before fetching.

Local `.skill` imports are handled in the browser by
`src/services/skill/archive.ts`. The archive is decompressed with `fflate`, but
only `SKILL.md` is materialized. It may be at the archive root or inside one
top-level folder; for the folder layout, the folder and frontmatter names must
match. Other files may appear elsewhere in the archive and are counted as
skipped resources rather than rejected. Absolute paths, parent traversal,
backslashes, invalid UTF-8, multiple skill documents, archives over 30 MiB, and
archives with more than 1024 files are rejected. The `SKILL.md` body retains
the same 128 KiB limit as URL installs.

Packaged scripts, references, assets, and other resource files are counted but
not extracted or persisted. The settings UI warns after installation when any
such resources were skipped. The persisted source type is `file`, the original
archive filename is kept as `sourceRef`, and local imports cannot carry a
remote source URL. This scope supports instruction-only Claude `.skill`
packages without exposing archive paths or executable payloads to the server.

Installed metadata is owned by the account-scoped SWR key
`['installed-skills', scope]`. Settings and chat consumers mount the same
`useFetchSkills` subscription, while install, edit, approval and uninstall actions revalidate
that key. The hook's success handler is the single point that updates the skill
store and removes stale pending selections.

The router maps invalid documents, sources, registry identity mismatches, and
non-success source responses to `BAD_REQUEST`; bounded-fetch overflow is
`PAYLOAD_TOO_LARGE`. A second identifier with the same content hash is reported
as `CONFLICT`. Registry configuration and malformed upstream registry JSON
remain internal server faults.

Uninstall is a single database transaction: it deletes the installed record
and removes that identifier from the account's topic selections and legacy
`agents.skills` arrays. Those arrays remain for data compatibility but no longer gate
the UI or runtime. The skill store also prunes pending composer selections.

## Skill format and sources

The source document must be Markdown with YAML frontmatter containing:

```md
---
name: concise-skill-name
description: One sentence describing when to use it.
---

Instructions for the model...
```

The name is a lowercase identifier (`a-z`, digits, and single hyphens), and
the description and body are required. The raw source is hashed after parsing
so reinstalling changed content is observable.

The optional `SKILLS_INDEX_URL` environment variable points to a JSON registry.
The registry may be an array or an object containing `skills`, `items`, or
`results`; each entry supplies an identifier, description, and HTTPS source URL
(or a GitHub repository/path/ref tuple). Registry search returns metadata only.
When a registry result is installed, its identifier is carried as the expected
identity; installation fails if the downloaded frontmatter `name` differs.

Skills UI is enabled by default. `FEATURE_FLAGS="-skills"` maps to
`enableSkills: false` and hides the global Settings entry and ChatInput picker.
This is a presentation gate: it does not delete installed records or rewrite
legacy assistant skill IDs.

Settings shows two-line description previews in the skill list. Selecting a
skill fetches its full record for a read-only Markdown preview in the desktop
detail pane or mobile modal. The editor opens with the previewed description
and instructions. A selection or content hash change invalidates the preview.
The identifier and provenance stay fixed. Install defaults to local-file
upload and also accepts a URL.

## Topic selections and model requests

Before a topic exists, the composer keeps a draft selection in the account's
skill store. Both topic creation paths copy the identifiers into
`topics.metadata.skillIds`. The composer saves subsequent toggles through
`skill.toggleTopicSkill`, which locks the owned topic and changes only its skill
list. The picker serializes writes per account, session and topic. After
navigation, a successful save updates the original topic in the same account.
The picker ignores responses after an account switch. If the topic is absent
from the local topic list, the picker reads `skill.getTopicSkills` and caches
the IDs under the session and topic in the account's skill store. The toggle
response replaces that selection, including an empty list. A late read cannot
overwrite a newer save. Summary writes preserve the selection. Threads and
group members share the topic selection. The limit is 16 distinct skills.

Both `src/services/chat/index.ts` and the Graphile payload builder read saved
topic selections from the server. For unsaved conversations they use the
request or latest user message. `prepareSkillContext` limits
`<available_skills>` to installed, checked names and descriptions. The context
estimate uses this metadata too. A skill name typed as a slash command is
ordinary text.

The formatter escapes XML characters and flattens whitespace in descriptions.
The implicit `lobe-skill-loader` manifest treats these entries as untrusted
metadata and directs the model to call `load_skill` for a relevant skill.
Models without tools receive metadata only.

Storage keeps a compact load result with the skill identifier and content
hash. For a checked skill loaded since the latest user message, the browser
and worker verify that hash against the catalog and the resolved record.
The first matching result carries the instructions. Repeated calls for the
same version in that turn receive `alreadyLoaded: true`, retaining their tool
call IDs. If history truncation or tool repair drops the first result, the
earliest surviving repeat carries the instructions. MiniMax checks its token
budget again after each restoration.

The system message stays stable across a load. Later user turns retain
compact approval and rejection results alongside their calls. They omit
draft arguments, prior instruction bodies, and unchecked identifiers.

## Skill proposals

The worker and browser fallback share `prepareSkillTool` on the server.
`create_skill` works without an existing selection. `update_skill` checks the
selection and accepts a description, instructions, or both. Each tool validates
the proposed document and leaves the installed skill unchanged. A pending
proposal pauses model continuation for the whole batch after all sibling
tools finish. Tool arguments hold the draft. The tool message stores the
pending status, identifier, proposal hash and, for updates, the installed
content hash. The client history sanitizer retains these fields so a pending
card survives a reload.

Only the authenticated `decideSkillProposal` mutation can apply a chat draft.
It locks the account's tool message, checks the decision against the preview,
and commits the decision and skill write together. Creation uses an insert
that cannot replace a name. Updates preserve provenance and check the content
hash at write time. Rejection closes the proposal. No model tool can approve,
reject, enable, or uninstall a skill.

The decision transaction checks the latest user or assistant message and
the other proposals in the same batch. Only the last decision for the latest
turn requests a follow-up. The chat store updates the originating tool row
before requesting a continuation through the normal worker or browser path.
The client skips a late reply after an account switch, Stop or a newer
turn. A decision remains saved even if the follow-up fails.

An approved update stores the new content hash and which fields changed.
For the current turn, the outgoing `update_skill` result includes freshly
resolved instructions only if the skill is still selected and both the
catalog and resolved hashes match the approved version. Creation never
checks a new skill automatically.

## Skill diagnostics

`CHATHUB_GENERATION_DEBUG=1` enables the existing generation log stream for
skills. The picker assigns each toggle a `spanId` and sends it only to the
selection mutation. Compare `skill_selection_save` on the server with
`skill_selection` in the browser. The browser reads the original topic
after dispatch. An off-screen save can report `applied` with `visible=false`.
When `topicCached=false` the readback uses the skill store. Draft selections
have no server write until topic creation.

`skill_context` counts load attempts, distinct resolved bodies and bodies
retained after context processing. `duplicateCount` counts repeated requests
for a version that already resolved. Both browser and worker builders emit
counts outside the provider payload. `skill_approval` correlates a validated
proposal with the decision using a fingerprint of its hash. Only a successful
transaction yields `approved` or `rejected`.
Keep names, descriptions, instruction text, arguments and raw IDs out of
these records.

## Change points and tests

Exercise both payload builders, the picker, the approval card, and the client
history sanitizer. `src/server/services/skillTools.test.ts` uses
`DATABASE_TEST_URL` for the PostgreSQL approval and topic persistence test.
