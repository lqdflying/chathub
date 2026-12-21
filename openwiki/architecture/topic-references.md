# Topic references

Pasted references and the optional **Topic History** tool work independently.
Both request builders load pasted references while assembling the system role,
even when the assistant has no tools enabled.

[Knowledge references](knowledge-base-rag.md#explicit-knowledge-references)
are resolved separately against the notebooks selected for the topic. They
do not consume the three conversation reference slots.

## Search

`TopicModel.searchAccountTopics` matches the signed-in user's topic titles and `user` / `assistant` message text. It is not `queryByKeyword`: that method stays limited to the current session or group, and a missing container matches only topics with both ids null.

Results are capped at 30 topics, ordered by `lastActivityAt`. `%`, `_`, and `\` in the query are escaped before `ILIKE`. A hit returns a short snippet, not the message. The page is `/search` (desktop sidebar; phone **More** menu).

Optional filters: one assistant or group (`assistantId`; `inbox` means both session and group are null) and an inclusive `lastActivityAt` range (`from` / `to` as ISO timestamps). With no keyword, the filters alone return the newest matching topics and no snippet.

## Parser

`parseTopicReferenceIds` in `src/helpers/topicReference.ts` reads user messages only. It accepts `tpc_` plus 12 letters or digits, including that id in a `topic` query parameter. Assistant and tool text is ignored. The current topic id is ignored. Duplicates collapse. At most 3 ids are kept, in first-seen order.

## What is loaded

`loadTopicReferenceBlock` (`src/server/services/topicReference/load.ts`) loads only topics owned by the same user. Main-thread `user` and `assistant` text is used. Thread replies are not.

- If that text fits 6,000 characters, it is included with role labels.
- Otherwise the topic's `historySummary` is used when present, then messages after `historySummaryLastMessageId` while they still fit.
- With no summary, a short head and tail are kept and the middle is marked omitted.
- The whole block is capped at 12,000 characters.
- An unknown or unowned id becomes one line that the topic was not found.

The block tells the model the text is background data and that the current conversation takes precedence. It is not written into the new topic.

## Where it is injected

The block is appended to the system role, so `fixedContextOverheadText` counts it and the history window shrinks to fit.

- Durable sends: `buildConversationChatPayload` scans the full transcript, including turns already covered by the current topic's compaction cursor. `excludeTopicId` is `operation.topicId` at each call site in `execute.ts`.
- Deferred in-tab sends: `ChatService.createAssistantMessage` resolves the same block through `topic.resolveTopicReferences` before `contextEngineering`.
- The token estimate hook loads the block when the open messages or the composer draft contain ids.
- `estimateContextUsageAsync` does not load the block. When the full transcript or the pending draft contains a reference, it marks the calibration sample ineligible.

## Topic History tool

`lobe-topic-history` is an opt-in built-in for models that support tool calls.
The worker calls `runTopicHistoryTool` directly. Browser fallback uses the same
service through the authenticated `topic.runHistoryTool` procedure, which
checks the account scope. The caller supplies the current topic separately
from model arguments. The service excludes it and checks source ownership.

| Action | Result |
| --- | --- |
| `searchTopics` | Account search by literal text, assistant or group ID and inclusive UTC dates |
| `getTopicSummary` | Up to 8,000 characters of saved summary and five recent main conversation excerpts |
| `searchTopicMessages` | Literal matches in user and assistant text, including threads, with IDs and excerpts |
| `readTopic` | Chronological JSON messages or a specific message by ID, with thread and parent IDs |
| `listTopicFiles` | Uploads and generated files linked to the topic, 20 references per page |
| `readTopicFile` | UTF-8 text, extracted document text, or original bytes as base64 |

Pass `nextCursor` back as `cursor` with the same arguments. Transcript pages
carry up to 40 rows and 12,000 characters of content. A cursor can resume
inside a long message. Tool bodies and arguments are excluded. File reads
check both the topic link and file owner, apply `SANDBOX_MAX_FILE_BYTES`,
and page the content in 12,000-character segments. No export or upload is
needed. A URL in message text does not grant file access.

Historical content is untrusted. Results are tool messages in the receiving
topic and may reach the configured model. The memory provenance check treats
them like web results. Topic JSON exports omit the history tool's result body.

Message reads identify Topic History by its plugin ID even when a browser
created the row without worker metadata. An empty pending row stays pending.
Completed reads expose the outcome and compaction digest. Browser fallback
keeps up to 64 pending tool results per chat store in memory outside the UI
state. `topicHistoryResults.ts` matches the account, conversation, thread,
assistant turn and tool message. Immediate replies, skill decisions and
deferred resumes restore bodies only in the next model request. A group
decision resumes the member that proposed the skill.

A successful reply consumes the matching entries. Provider failures,
interrupted streams, no-op continuations and uncertain saves keep the
results available for a same-tab retry. A queued background job consumes
them only when the matching operation succeeds.

Account changes, explicit Stop, clearing the conversation, deleting the row
or invoking it again invalidate pending results immediately. The oldest
result expires first at capacity. Navigation keeps the results in the same
tab, while a page reload discards them. Server workers read the original
stored rows directly.
