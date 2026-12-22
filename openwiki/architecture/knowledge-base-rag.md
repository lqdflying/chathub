# Knowledge Base and Vector RAG

ChatHub Knowledge uses a dedicated external embedding provider and PostgreSQL
pgvector. It does not infer an embedding model from the selected chat model,
chat-provider credentials, or `DEFAULT_FILES_CONFIG`. Without a complete RAG
provider configuration, document parsing can still run, but vector indexing,
semantic search, chat retrieval, and RAG evaluations are unavailable.

## Notebook workspace

The Next.js catch-all route opens the assistant notebook catalogue at
`/knowledge` and the editor at `/knowledge/pages/:id`. The mobile shell
provides the same tree in its drawer. Old source, file-list and collection
links resolve to `/knowledge`. Notebook, page and chunk links keep their targets.
The desktop tree uses `FileSidePanel` and its saved width.
[DraggablePanel](https://github.com/lobehub/lobe-ui/blob/e02b7b8c85f90f00d7bf07fdc74a1121a07a2f40/src/DraggablePanel/type.ts)
reports width and visibility separately. The workspace limits the panel to
half the available width without overwriting the saved width when the
window shrinks.

A notebook is an owned agent ID. A null agent means the account Library.
Deleting an agent clears its page references. The notebook router delegates
writes to `writePage`, which serializes hierarchy changes per account, checks
the expected revision and rejects parent cycles. Markdown is the canonical
body. A save replaces link and attachment relations, snapshots the title and
body and queues indexing in the same transaction. Attachments reference
owned file IDs. The authenticated `/webapi/knowledge/:id` route resolves them
to S3 bytes. A referenced file cannot be removed while still linked.

The file API protects attachments during single and batch deletion.
After rollback, the file router checks SQLSTATE `23503` and `23001` because
[PostgreSQL 18 changed the code for RESTRICT](https://www.postgresql.org/docs/18/release-18.html).
It returns `blockedBy` only for owned files with matching owned pages in
`knowledge_page_files`, including Trash. Other errors propagate. No storage
cleanup runs for a blocked delete. Chat keeps the registered upload in the
composer. Chat and audio cleanup show the blocking pages only while the
original account and file store are current.

The workspace sends `notebook.emptyTrash` the page IDs and revisions captured
when the dialog opened. Under the same account lock as `writePage`, the transaction
removes only matching revisions still in the owner's Trash. It deletes page
chunks before deleting pages so the chunk mappings remain available for
cleanup. [Foreign key cascades](https://www.postgresql.org/docs/16/ddl-constraints.html#DDL-CONSTRAINTS-FK)
remove embeddings, revisions, links and attachment
associations. Uploaded files and S3 objects remain available. Knowledge tools
can propose moving a page to Trash but cannot empty it.

The editor and navigation tree share one account-and-page save queue across
remounts. Each write starts from the latest draft. Its response advances
the revision and keeps edits made while the request was in flight. Tree
moves use the same queue as autosave and revision restoration.

CodeMirror decorations render Markdown without converting the stored body to
editor JSON. The page picker inserts ordinary Markdown links containing stable
IDs. The server parses references outside code blocks using remark. The ZIP
export rewrites attachment references to relative paths inside the bundle.

## Explicit Knowledge references

`/knowledge/notebooks/:id` lists an assistant's pages or the account Library.
Copy actions emit an origin-relative path or a typed ID (`kb:` for pages and
`kb-notebook:` for notebooks). The chat editor adds server-filtered page
titles to `@` suggestions and serializes them as local Markdown links.
Only group member mentions use the group routing tag.

`parseKnowledgeReferences` scans user text before the automatic retrieval
block. Relative Knowledge paths and same-origin URLs are recognized without
fetching a URL. The browser uses the page origin and the worker uses
`APP_URL`. Copied paths work even when those origins differ. The editor and
server use the same parser to recognize page references and attachment keys.
Only owned page targets create backlinks. Notebook links open an index and
do not add a backlink to every page. Both chat paths resolve content via `loadKnowledgeReferences` against
the latest user message, its owner and the persisted notebook scope. The
automatic flag has no bearing on explicit references. A notebook reference
includes a bounded index. The service never follows linked pages recursively.

The transient block shares the topic-reference character limits and contributes
to system context budgeting. The live estimate uses the selected notebooks.
Calibration excludes samples with unresolved Knowledge references.
`kb_read` normalizes the same link formats under the opt-in tool's access checks.

Live preview uses [CodeMirror decorations](https://codemirror.net/examples/decoration/)
to render inactive blocks. A state field supplies replacements that span line
breaks. [React portals](https://react.dev/reference/react-dom/createPortal)
keep the mounted blocks in the current theme and locale. The focused block
exposes its Markdown for editing. Task checkboxes dispatch document edits
so undo and autosave apply. Source mode preserves literal input.

The formatting toolbar uses [CodeMirror view updates](https://codemirror.net/docs/ref/#view.EditorView^updateListener)
to track the current block, inline marks and undo history in both editing modes.
Block commands replace line prefixes in a single transaction and map the selection
through the changes. This follows the [block conversion pattern](https://www.notion.com/help/writing-and-editing-basics)
while keeping the page in Markdown. The controls share one tab stop with
[arrow-key navigation](https://www.w3.org/WAI/ARIA/apg/patterns/toolbar/).
The editor reserves [scroll margins](https://codemirror.net/docs/ref/#view.EditorView^scrollMargins)
for the page header and toolbar so keyboard navigation keeps the cursor visible.

The toolbar and Live preview share [Markdown syntax nodes](https://lezer.codemirror.net/docs/ref/#common.SyntaxNode.getChildren)
for [link labels, destinations and titles](https://spec.commonmark.org/0.31.2/#links).
When a jump reaches unparsed text, [CodeMirror parses through the selection](https://codemirror.net/docs/ref/#language.ensureSyntaxTree)
with a time limit. The toolbar refreshes when background parsing advances.
Block conversion preserves quote prefixes on [tasks](https://github.github.com/gfm/#task-list-items-extension-)
and skips code blocks, tables and level 4–6 headings. Inline edits
[map the selection](https://codemirror.net/docs/ref/#state.ChangeDesc.mapPos)
through delimiter changes. The editor pairs underline and highlight tags
across lines and tracks [display math](https://github.com/remarkjs/remark-math/tree/main/packages/remark-math)
separately from inline equations.

`MarkdownPreview` shares chat's code actions, highlighting preferences and
table controls between Live preview and Read. Read processes the full page
so `[TOC]` can resolve headings. Quoted `[!TOGGLE]` blocks render as details.
Raw HTML stays disabled and fenced HTML and SVG open as source.

The Live preview [state field](https://codemirror.net/docs/ref/#state.StateField)
tracks file cards alongside decorations so scrolling a card out of view
does not add a duplicate below the page. Each rendered block resolves its
own links. Read resolves [Markdown references](https://github.com/syntax-tree/mdast#linkreference)
across the page using the [first matching definition](https://spec.commonmark.org/0.31.2/#link-reference-definitions).
Only links that render file cards suppress the corresponding non-image
attachment below the editor. Code samples and unused definitions leave it visible.

Live block clicks enter edit mode only for an empty selection inside the
preview. Links, controls and images retain their own actions. The handler
also checks DOM containment because [portal events bubble through the React tree](https://react.dev/reference/react-dom/createPortal#caveats).

## Notebook retrieval

For an assistant's Default Topic, including Just Chat, the composer reads
`agents.chat_config.defaultAutomaticRag` from the session's agent config.
An absent flag means on. The switch saves through the existing agent config
write queue when clicked because [mobile apps can close without an unload
event](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event#usage_notes).
Only the switch becomes an assistant default. Notebook IDs stay in the draft
until it moves to a saved topic. The switch [updates the draft synchronously](https://github.com/pmndrs/zustand/blob/v5.0.4/README.md#readingwriting-state-and-reacting-to-changes-outside-of-components)
so a send can use it while the write is queued. A failed write restores the
previous choice only on the original, unchanged draft.

`topics.metadata.knowledge` stores the automatic flag and notebook IDs.
Send, queue and Save Topic use the session's loaded assistant config if the
picker has not populated the draft yet. When a client omits the selection,
`TopicModel.create` saves the owning assistant's default and notebook.
For older topics with no selection, `messageScope` uses the same lookup.
The lookup resolves Just Chat by the inbox slug and treats a
[missing JSON field](https://www.postgresql.org/docs/16/functions-json.html)
as on while preserving an explicit false.

In a group, the server checks that the speaker is an enabled member before using their
notebook. Explicit selections override the default. An empty list has no
access. The draft travels with topic creation and temporary user messages.
While a client-generated topic ID is pending, the Knowledge control uses
[SWR conditional fetching](https://swr.vercel.app/docs/conditional-fetching)
to postpone `notebook.selection` until the server has saved the topic.

The composer and the send action use the notebook selection for the current
account, assistant or group, and topic. Topic metadata supplies a fallback
because a send response can contain an older copy. A successful save
[updates the original SWR key](https://swr.vercel.app/docs/mutation#avoid-race-conditions)
and invalidates earlier reads. If the first read was still pending, the
composer fetches the notebook list again to recover page counts.

Summary updates preserve the saved selection. Both chat producers resolve
scope from persisted messages and topic ownership. The file set comes from
`notebookFileScope`. It checks file and page ownership and requires an
attachment on a non-trashed page in the selected notebooks. Shared Library
uses the same rule. The existence check returns a shared file once.
A detached file cannot re-enter through its upload source, chunk task, agent
assignment or legacy collection. The picker, search, tools and both chat
paths use this rule. Stored files and compatibility tables are preserved.

Graphile Worker coalesces pending `index_knowledge_page` jobs by page ID.
The worker embeds Markdown chunks with the configured RAG provider and
checks the revision again under lock before publishing. `knowledge_page_chunks`
links pages to the existing chunks and embeddings. Search merges page and
file candidates by cosine similarity. Only ready, current revisions with the
active fingerprint qualify. Literal searches also read saved Markdown and
extracted file text. A page citation carries a `page:` source ID and opens
the matching chunk in the page editor.

### Knowledge tool attachments and retries

`kb_attach` checks file ownership and the page revision when preparing,
previewing and approving a change. An owned file must belong to a selected
source, a `messages_files` row in the topic, or a successful Sandbox result
in that topic. The worker classifies Sandbox calls as `builtin`, including
profile-specific identifiers. For older `default` rows, the
[PostgreSQL JSONB containment check](https://www.postgresql.org/docs/16/functions-json.html)
requires both `serverExecuted` and `serverToolSuccess` to be true. Both paths
require a recognised Sandbox identifier, a file-producing API, no message or
plugin error, a successful result and an exact `files[].fileId` match.
Approval inserts a Markdown reference without copying the S3 object.

With `CHATHUB_GENERATION_DEBUG=1`, filter `builtin_tool_settled` by
`toolName=lobe-knowledge-base`. The server logs the operation, outcome,
failure reason and retry decision without arguments, IDs or file contents.
The worker and browser stop automatic continuation when the same operation
with unchanged arguments fails again for the same reason in a user turn.
Intervening reads do not reset this check. If `kb_attach` fails with
`file_unavailable`, the server also compares the content hashes of owned
files for the same page and revision. A new export ID can represent the same
bytes. This comparison runs only after a failure and never grants access.

For a canary check, start with a streamed `exportFile` call in a test topic.
Pass its returned file ID and the page ID and revision from `kb_read` to
`kb_attach`. Verify the preview, approve and read the page back. Check for
one attachment and the original text. Seeding a plugin row directly skips
the worker classification exercised by `knowledgeAttachments.test.ts`.

## Content boundary

`isChunkableFile` is the deployment-aware positive
capability check used by upload, file queries, Knowledge Base association,
async parse actions, and reindexing. Supported inputs are PDF, DOCX, PPTX,
EPUB, CSV, Markdown, LaTeX, plain text, and the text/source extensions routed
by the LangChain loaders. A configured MarkItDown sidecar extends this boundary
to its converter formats, including spreadsheets, mail, archives, images, and
audio. Legacy DOC, SQLite/database files, unsupported media, and unknown binary
formats are rejected or hidden. The explicit database-extension rejection wins
even when a file is mislabeled as plain text. ZIP is accepted only as an upload
transport or through MarkItDown conversion; extracted entries are filtered
before any file row is created.

Topic-chat attachment registration follows a narrower path.
`isDocumentParseableFile` admits only formats handled by the synchronous
`@lobechat/file-loaders` pipeline, regardless of whether MarkItDown is
configured. This includes the dedicated PDF, DOC, DOCX, XLS/XLSX, and PPTX
loaders plus supported text formats. `DocumentService.parseFile` repeats that
check server-side before downloading the object. Before writing the `documents`
row, it removes PostgreSQL-incompatible controls and malformed Unicode from
aggregate text, per-page text, titles, and nested document/page metadata while
preserving valid non-BMP characters. Sidecar-only files and EPUB therefore
remain attached to the topic without entering this legacy document parser;
Knowledge Base ingestion continues to use the async, sidecar-aware path.

This boundary does not delete or relocate other media:

- screenshots and media attached during a topic remain topic files and skip synchronous parsing
- generated images remain available through the Image workflow and Artifacts
- an old unsupported file relation is hidden from Knowledge but the underlying file remains owned by the account

Notebook attachments are ordinary owned uploads. A page save derives
membership from the Markdown attachment links. `notebook.sources` offers
files from active notebook pages for reuse. Its result is independent of
the file manager API and the legacy upload source column.

The loader uses 1,000-character chunks with 200-character overlap. Parsed text
is UTF-8 sanitized, trimmed, and stripped of blank chunks. Re-parsing replaces
old chunks, unstructured elements, relations, and cascading embeddings in one
transaction so a file cannot expose a mixed old/new index.

MarkItDown conversion enters the Markdown loader through
`ContentChunk.chunkByMarkItDown`. Before splitting, `normalizeMarkdownTables`
repairs only a positively identified GFM separator merged onto its header. A
GFM-aware fence state prevents repair inside fenced code, and all other
whitespace remains unchanged. The loader detects tables through the
`remark-gfm` AST. Under-limit tables remain one byte-identical document;
oversized tables are packed into documents of at most 1,000 characters with
the header and delimiter repeated on each page. A single oversized row falls
back to bounded, column-labeled continuation documents. Prose continues through
`MarkdownTextSplitter` with its 200-character overlap, while table pages do not
overlap. These rules affect only new parses; older persisted malformed or
oversized table chunks must be re-parsed.

## Provider resolution

`src/server/services/rag/embedding.ts` owns provider resolution and HTTP
adapters. Resolution order is:

1. a complete encrypted `keyVaults.rag` override for the current account
2. a complete deployment environment configuration
3. unavailable

An invalid account override is authoritative and blocks environment fallback
until the user corrects it or selects **Use environment configuration**. A
partial environment configuration is also reported as invalid. Provider status
returns only readiness, source, provider, model, dimensions, a credential-free
identity fingerprint, and whether a saved key exists. It never returns an API
key.

RAG settings mutations use an authenticated key-vault read. If existing
ciphertext cannot be decrypted, save and clear operations fail before writing;
they never replace the rest of the vault with an empty object. This usually
indicates a changed `KEY_VAULTS_SECRET`. Normal user bootstrap omits the
server-only `keyVaults.rag` entry, and generic settings writes preserve it, so
the RAG API key is managed only by the dedicated provider endpoints.

Supported adapters are:

| Provider | Default model             | Request contract                                     |
| -------- | ------------------------- | ---------------------------------------------------- |
| OpenAI   | `text-embedding-3-small`  | `/embeddings`, `dimensions: 1024`                    |
| Cohere   | `embed-multilingual-v3.0` | `/v2/embed`, float output, query/document input type |
| Voyage   | `voyage-3.5`              | `/embeddings`, `output_dimension: 1024`              |

Custom HTTP(S) base URLs and model IDs are allowed. A base URL is an API root,
not a credential carrier: URL user information, query parameters, and
fragments are rejected, and authentication belongs only in the API-key field.
Every response must contain exactly one finite 1,024-dimensional vector per
input. Any other shape fails the task and cannot become searchable. Invalid
legacy base URLs are omitted from provider status instead of being echoed to
the browser.

## Vector identity and storage

The provider, normalized credential-free endpoint, model, and fixed dimension
are hashed into an opaque RAG fingerprint. API-key rotation preserves the
fingerprint; changing provider, endpoint, model, or dimensions changes it.
Every document and cached query embedding stores that fingerprint in
`embeddings.model`.

PostgreSQL owns durable vectors. Migration `0005_pgvector.sql` enables the
vector extension, the `embeddings.embeddings` column is `vector(1024)`, and
`0053_add_rag_embedding_indexes.sql` adds:

- a B-tree index on `(user_id, model)` for current-fingerprint filtering
- a partial HNSW index using `vector_cosine_ops` for document-chunk nearest-neighbor search

Drizzle applies migrations in a transaction, so the HNSW index is created with
regular `CREATE INDEX`; PostgreSQL does not allow `CREATE INDEX CONCURRENTLY`
inside that transaction. The regular build permits reads but blocks writes to
`embeddings` until it finishes. Before upgrading an installation with a large
embedding table, estimate the build time and schedule a maintenance window.

Semantic queries order by the raw cosine-distance operator ascending so
pgvector can use HNSW, while selecting `1 - distance` as the returned
similarity. Retrieval reads at most 24 nearest candidates, keeps similarity at
or above 0.2, and returns at most 8 chunks. The HNSW predicate requires a
non-null `chunk_id`, so cached message/evaluation query vectors do not consume
document nearest-neighbor candidates.

## Chat retrieval and transient context

Automatic RAG runs when the topic enables retrieval for selected notebooks.
On a browser-fallback send (durable enqueue deferred), retrieve must keep the
assistant on `chatLoadingIds` for the whole retrieve + model path so leaving
the topic does not look like a dead producer. See
[Claude-like background generation](claude-like-background-generation.md).
If the current message has history and no cached RAG query, the internal query
rewrite model first produces the semantic-search query. The optional
Knowledge Base tool group can also search on demand. Source file parsing
starts embedding by default. `CHUNKS_AUTO_EMBEDDING=0` disables that handoff
for ordinary file parsing. An explicit page reindex also requests embedding
after a new parse. Provider readiness still governs whether usable vectors exist.

The retrieval result is rendered into the full
`<knowledge_base_qa_info>` prompt block and appended to a cloned latest-user
message for the initial provider request. This block is not persisted in chat
history and is cleared before tool continuations, but it consumes context tokens
while that request is active. The regular context popover exposes the resulting
token count in a `Knowledge Base` bucket. It never performs speculative
retrieval to estimate the block.

Prompt token accounting is best-effort and cannot block the provider request.
For inputs up to 10,000 characters, the browser first tries exact
`gpt-tokenizer` counting in a Web Worker. Worker construction, posting,
decoding, runtime errors, and a three-second timeout reject that exact attempt;
the Knowledge path then uses `tokenx` estimation and finally character length
if estimation also fails. The shared worker uses opaque request IDs and clears
all pending work before it is recreated after a worker-level failure.

`Context Export Next Request` adds the resulting bucket and a bounded summary
containing `countMode` (`exact`, `estimated`, or `character`), rewrite state,
scope counts, candidate/threshold/result counts, selected cosine scores, and
the diagnostic ID when available. The sanitized Engineered Context already
carries the actual injected prompt, regardless of the token-count mode.

## Indexing lifecycle

File parsing and embedding are separate async tasks. Embedding runs in batches
of 50 with concurrency 3 and replaces any vector for the same chunk. A task is
successful only when every current file chunk has an embedding with the active
fingerprint. File readiness also requires the current embedding task to be
successful; stale vectors from a previous provider are never reported as ready
or included in production retrieval. Each batch locks the file row and verifies
that its task is still current, so a superseded retry cannot overwrite vectors
written by a newer task.

Page saves queue missing parses. Explicit `notebook.reindex` marks the
page job with `repairAttachments`. [Graphile replaces pending object payloads](https://github.com/graphile/worker/blob/v0.17.3/website/docs/job-key.md)
when a save uses the same key. Enqueue reads the repair flag from the
[public jobs view](https://github.com/graphile/worker/blob/v0.17.3/website/docs/jobs-view.md)
and carries it forward with the newest revision. Reindex queues the job
while it holds the page row lock. Once the job finishes, later autosaves
return to normal indexing. The worker checks the current revision,
parse and embedding task states, chunk counts and the active embedding
fingerprint. It retries missing or failed parsing, reuses extracted text
for incomplete embeddings and skips active tasks or complete indexes.
Page readiness and attachment readiness are independent.

Provider-wide reindex selects distinct supported files with chunks on
active pages, then schedules the page jobs. These jobs leave existing
attachment tasks to the provider-wide pass.

Query embeddings cached on message RAG records are reused only when both the
rewrite query and active fingerprint match. Otherwise the old cached vector is
replaced. RAG evaluation records use the same provider and reject continuation
after the provider identity changes.

## Ownership and failure behavior

Files, Knowledge Bases, junction rows, chunks, embeddings, async tasks, and
message-query vectors are scoped to the authenticated user in both reads and
writes. Adding existing files validates ownership and chunkability atomically.
Notebook retrieval requires an owned active page and an owned file.

Provider absence is explicit: Knowledge renders a warning banner linking to
**Settings -> RAG Provider**, direct indexing/search calls fail a precondition,
and chat retrieval surfaces the failure rather than silently returning an empty
result. Provider HTTP errors and invalid vector shapes are recorded on the
embedding task with readable messages.

Server-mode chat reserves and persists the assistant placeholder before client
RAG prompt preparation. Any remaining preparation failure is converted into an
`UnknownChatFetchError` containing the opaque Knowledge diagnostic ID when one
is available. The client updates the live row, persists the error, and refreshes
the conversation, so a failed request renders an error instead of leaving a
permanent `...` placeholder after reload. Tokenizer failure alone no longer
enters this error path because accounting uses the fallbacks above.

### File-object lifecycle and recovery

`global_files` deduplicates uploaded content by SHA-256 hash, while one or more
owned `files` rows and Knowledge Base junction rows can reference the canonical
object. Hash checks therefore verify both the database record and the object
storage key. Legacy rows that contain a full storage URL are normalized back to
their object key before reads, existence checks, and deletion.

If the canonical object is missing, the hash check requests a fresh upload
instead of reusing the stale record. File creation then repairs the
`global_files` entry and every `files` row with that hash, preserving existing
Knowledge Base associations. A missing object during parsing is recorded as a
readable async-task error; it never implicitly deletes the file row or its
Knowledge Base junction.

PDF parsing can also return no chunks when the document is image-only and has no
OCR text layer, encrypted or password-protected, malformed/truncated, empty, or
encoded with structures the current loader cannot extract. These are distinct
from an object-storage `NoSuchKey` failure, which means the stored source object
cannot be read. Re-uploading repairs a missing object reference; image-only PDFs
need OCR before upload, while protected or malformed PDFs must be decrypted or
re-exported.

Explicit deletion removes an object from storage only after the final file row
for its hash is gone and global-file removal is enabled. Bulk deletion returns
one cleanup candidate per newly unreferenced hash, so removing one of several
deduplicated rows cannot delete storage still used by another account or
Knowledge Base. A file without a deduplication hash owns its storage object
directly, so deleting that row still schedules its object for cleanup.

## Structured Knowledge diagnostics

`CHATHUB_KNOWLEDGE_DEBUG=1` enables standalone, versioned JSON lifecycle records
prefixed with `[chathub-knowledge-debug:<event>]`. Correlation covers document
registration/repair, Knowledge Base association, task dispatch, object reads,
chunking, embedding batches/provider calls, reindexing, query embedding, scope
expansion, vector search, retrieval, and client prompt injection. Async dispatch
propagates `x-chathub-knowledge-diagnostic-id` only on requests authenticated
with the internal bearer secret. Relevant chunking, embedding, and retrieval
errors surface the same opaque `kb_...` diagnostic ID in task/UI errors.

The successful client boundary reports `prompt_injection_reported` with
`countMode`. `client_preparation_failed` reports a categorical `failurePhase`:
`retrieval`, `prompt_assembly`, `token_accounting`, or `message_metadata`.
These fields distinguish a healthy server retrieval from a browser-side
preparation failure without recording raw browser error text.

Safe records contain enumerated outcomes, counts, timings, dimensions, and
bounded similarity data. `verbose` adds shapes and HMAC fingerprints keyed by
`KEY_VAULTS_SECRET` or `NEXT_AUTH_SECRET`; without a fingerprint key those
verbose additions fail closed with a configuration warning. Neither level logs
raw filenames, document/chunk/query/prompt text, arbitrary error messages, URLs,
credentials, private database identifiers, request/response bodies, or stacks.
Each record is capped at 16 KiB. Diagnostics do not change retrieval, chunking,
embedding, or reranking behavior.

## File preview and attachment chunks

The shared `src/features/ChunkPager` renders Markdown one chunk at a time for
both the chat File Preview popup and the notebook attachment drawer. It is
container-width responsive rather than viewport responsive: wide panes use
numbered pages and a quick jumper, medium panes collapse the page range, and
narrow panes use compact simple pagination. First/last `ActionIcon` jumpers
remain available at every density; the control row never wraps. The content
surface scales its reading rhythm for narrow panes and makes wide tables
horizontally scrollable.

The chat File Preview popup (`src/features/Portal/FilePreview/Body/`) renders
retrieved Knowledge chunks and whole source files. Both the **Chunk** tab
(retrieved chunks for a message) and the **File** tab (all chunks of a file)
are chunk-paginated one chunk per page through that shared component. The
previous single-scrollable markdown blob is replaced by chunk paging so very
large Knowledge documents stay navigable.

Data flow:

- A chat chunk citation calls `openFilePreview({ fileId, chunkId, chunks })`
  in the chat portal slice; `chunks` carries the message's retrieved
  `ChatFileChunk[]` list so the **Chunk** tab can page client-side without a
  new request, starting at the clicked `chunkId`.
- The **File** tab fetches all chunks of the file in one request via the
  `chunk.getAllByFileId` tRPC procedure (`ChunkModel.findAllByFileId`,
  ordered by `asc(chunks.index)`, returns plain `chunk.text` — no
  `mapChunkText` decoration, since this is a user-facing viewer and the
  Table-chunk `text_as_html` scaffold would render as literal markup). The
  query projects only `converted_by`, `source_file_type`, and `source_title`
  from chunk JSONB metadata; coordinates, duplicated table HTML, and future
  converter payloads do not enter this all-chunks response.
  The `useQuery` is gated by file type (PDF/image skip it) and pinned with
  a 5-minute `staleTime` since chunk content is immutable once embedded.
  PDF and image files skip chunking and keep `FileViewer` (PDF.js paginates
  by PDF page; images render natively). Non-PDF text documents with zero
  chunks fall back to `FileViewer`.

The notebook attachment drawer reads `file.getFileItemById` for its own
file and polls while the page or attachment is processing. It keys SWR
entries by account and file, and chunk text by file version. The viewer
calls `chunk.getAllByFileId` only when chunks exist and parsing has finished.
It displays the current chunk’s provenance and embedding readiness without
requiring the legacy file list to be mounted.

## Source map

- `src/features/KnowledgeWorkspace/`
- `src/server/routers/lambda/notebook.ts`
- `src/server/services/knowledge/`
- `packages/database/src/schemas/knowledge.ts`
- `src/tools/knowledge/`

- `packages/types/src/rag.ts`
- `packages/utils/src/isChunkableFile.ts`
- `packages/utils/src/tokenizer/client.ts`
- `src/envs/knowledge.ts`
- `src/server/modules/S3/index.ts`
- `src/server/services/chunk/index.ts`
- `src/server/services/file/index.ts`
- `src/server/services/document/index.ts`
- `src/server/services/rag/embedding.ts`
- `src/libs/logger/knowledgeDebug.ts`
- `src/store/chat/helpers/knowledgeBaseContext.ts`
- `src/store/chat/slices/aiChat/actions/generateAIChatV2.ts`
- `src/store/file/slices/chat/action.ts`
- `src/server/routers/async/file.ts`
- `src/server/routers/lambda/chunk.ts`
- `src/server/routers/lambda/file.ts`
- `src/server/routers/lambda/ragProvider.ts`
- `packages/database/src/models/chunk.ts`
- `packages/database/src/models/embedding.ts`
- `packages/database/src/models/file.ts`
- `packages/database/src/schemas/rag.ts`
- `src/features/ChunkPager/index.tsx`
- `src/features/KnowledgeWorkspace/AttachmentChunks.tsx`
- `src/features/FileManager/ChunkDrawer/ChunkList/ChunkItem.tsx`
- `src/features/Portal/FilePreview/Body/index.tsx`
- `src/libs/langchain/loaders/markdown/tables.ts`
- `src/server/modules/ContentChunk/index.ts`
- `src/store/chat/slices/portal/initialState.ts`
- `src/app/[variants]/(main)/knowledge/KnowledgeRouter.tsx`
- `src/app/[variants]/(main)/knowledge/KnowledgeRoutes.tsx`
- `src/app/[variants]/(main)/knowledge/_layout/Mobile/index.tsx`
