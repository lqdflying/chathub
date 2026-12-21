# MCP and Tools

ChatHub treats tools as a first-class product area. It supports built-in tools, MCP discovery and invocation, and reporting/telemetry around tool usage.

## Main service surface

`src/services/mcp.ts` is the main app-facing service. It handles:

- invoking MCP tool calls
- resolving Streamable HTTP MCP manifests
- reporting tool-call metadata asynchronously after execution

The browser service always calls the authenticated Tools tRPC client. MCP
connections, OAuth tokens, protocol clients, and tool-result persistence are
owned by the server.

## Product-level context

The root README positions Tools Hub as part of ChatHub's differentiation from upstream LobeChat. It mentions built-in tools such as:

- Picbed image and video hosting, backed by S3-compatible storage
- API Tester
- Password Generator
- an extensible sidebar for additional tools

The README also calls out MCP OAuth auto-discovery and server-side token storage as a major feature area.

## Discover catalog compatibility

Discover is retained as a direct-route compatibility surface for existing MCP
and plugin deep links, but it is not a primary product entry point. The main
sidebar and MCP Settings page do not link to it, its routes are marked
`noindex`, and Discover/plugin entries are omitted from generated sitemaps.
Keep the shared discovery service, store, types, and `/discover` routes intact
unless a later migration replaces every plugin and MCP consumer.

MCP Settings installs custom servers through **Add MCP Plugin** and manages the
installed list. It no longer presents a marketplace shortcut.

## Built-in chat tool visibility

Choose where the user controls each new capability. If an existing feature
already covers what the assistant can read or do, hide the underlying tool
from **Extension Tools**. If it expands that scope, show it in the picker
and leave it off until the user enables it.

| Tool | Picker | What controls access |
| --- | --- | --- |
| [Skills](skills.md) | Hidden | The model can load selected skills. Creating or updating a skill requires user approval. |
| [Memory](../architecture/context-engineering.md#two-tier-assistant-memory) | Hidden | The assistant's memory setting controls access to its own memory. |
| Todo | Hidden | The assistant can update a checklist in the current conversation. |
| Ask User | Hidden | Only the user can submit answers or skip the questions. |
| Read Assistant Role | Hidden | The assistant can inspect its own saved instructions without approval. |
| Update Assistant Role | Hidden | The user reviews and approves a change to the current assistant's instructions. |
| [Knowledge Base](../architecture/knowledge-base-rag.md) | Visible, opt-in | The assistant may access selected notebooks and propose changes for approval. |
| [Topic History](../architecture/topic-references.md#topic-history-tool) | Visible, opt-in | The user grants access to other conversations and their linked files across the account. |

The `hidden` flag in `src/tools/index.ts` only affects the picker. Decide
separately when the model can call the tool. Apply the same rules in the
worker and browser fallback, and enforce ownership and required approvals
on the server. For example, both paths use ChatHub's server to read Topic
History and check that the user owns the source topic.

### Knowledge Base tools

`lobe-knowledge-base` groups `kb_list`, `kb_search`, `kb_read`, `kb_create`,
`kb_update`, `kb_delete` and `kb_attach` in one opt-in manifest. Keep it out
of the implicit conversation tool IDs. Both producers use the conversation tool
service and verify the saved speaker's plugin selection. The service scopes
reads to the topic and prepares write proposals. The decision transaction
rechecks the speaker, scope, revision and proposal hash before applying a
change. A successful write records the saved page ID in its approval result.
The outgoing history keeps the operation and bounded target fields for both
decisions. It hides Markdown and append bodies. Pending changes survive reload.
The model cannot approve proposals.

### Checklists, questions and role changes

The worker and browser include the manifests in `src/tools/conversation`
by default for models with tool support. A role decision disables only
`update_assistant_role` for that assistant until the next user message. Both paths call
`prepareConversationTool` on the server. Each `update_todos` call stores
the full checklist in a tool message, with up to 30 steps and at most one
active step. Earlier cards show progress at that point in the conversation.
These steps are separate from group supervisor tasks.

`read_assistant_role` takes no arguments and continues without approval.
`loadSavedAssistantRole` resolves the speaker from the owned assistant
message and reads only `agents.systemRole`. A blank role returns an empty
string. The tool message stores a `roleRead` receipt. For the requesting
assistant's next model call, `prepareSkillContext` checks the parent and
tool call ID, then loads the saved text into the outgoing copy. The worker
reads it directly and the browser fallback uses `conversationTools.readRole`.
The read result preserves literal placeholders and excludes general
instructions, memory, tool prompts and pending drafts. Other group members
and later turns see only the receipt.

`ask_user` and `update_assistant_role` leave a pending tool message.
The tool arguments hold the questions or draft. The result holds the pending
status and a hash. The browser can reconstruct the card after a reload.
The model has no tool for submitting answers or approving changes.

The authenticated `conversationTools.decide` mutation serializes decisions
with skill approvals under the conversation write lock. It validates the
original request and answer choices. A role approval resolves the speaker
from the owned parent message, verifies the proposed and saved instructions,
and updates only that assistant's `systemRole` in the same transaction.
The server also checks for a prior role decision in the same user turn,
thread and group member when preparing or applying a proposal.
`prepareSkillContext` hides the draft arguments as `{}` in model history.
It adds a save confirmation to approved results in the outgoing copy only.
Both request builders use the decision before history truncation to remove
the update tool and its instructions. Only the last outstanding decision for
the latest turn can request a follow-up. In groups, each member can resume
its own turn after another member replies. A newer user message or another
reply from the requesting member supersedes that request. The popup and
continuation use the same rule within each thread.

After a role approval, the browser refreshes the saved instructions before
building the follow-up. The inbox uses the account-scoped `fetchInboxAgentConfig`
key even when navigation has unmounted its chat view. The worker prefers
the saved role over the browser snapshot on that turn and resolves inbox
approvals from the stored parent. Group requests retain their composed
member prompt and routing instructions.

With `CHATHUB_GENERATION_DEBUG=1`, join the post-commit `role_approval` and
worker `role_context` events by `messageHash`. The fingerprints cover the
approved draft, PostgreSQL's returned value and the role loaded for the
request. They use HMAC-SHA256 scoped to the decision and require
`KEY_VAULTS_SECRET` or `NEXT_AUTH_SECRET`. The worker checks the final
system messages separately for the literal role text.

## Built-in tools

Tools live under `src/app/[variants]/(main)/tools/` and share the left-side
tools navigation in `src/app/[variants]/(main)/tools/_layout/Desktop/Nav.tsx`.
The `tools` i18n namespace is sourced from `src/locales/default/tools.ts` and
served through `locales/en-US/tools.json` and `locales/zh-CN/tools.json`.

### Picbed

Picbed accepts browser-reported `image/*` and `video/*` files from the picker,
drag and drop, or the global paste handler (including Ctrl+V and Command+V).
`src/helpers/picbedMedia.ts` is the shared contract for client and Lambda input:
unsupported MIME types are rejected, and videos may be at most 20 MiB
inclusive. A mixed batch reports each invalid reason once, skips those files,
and continues uploading valid files sequentially. Successful URLs are copied to
the clipboard as a newline-delimited list.

The workspace keeps image records in the Ant Design preview group and renders
videos with native controls, inline playback, metadata preload, and no autoplay.
Both use the same fixed-height media viewport and the existing 20-item
pagination. `src/services/picbed.ts` validates before S3 upload, and the Lambda
create schema repeats MIME and video-size validation against client-reported
metadata before persistence. The create procedure also rejects storage keys
outside the authenticated database owner's generated upload prefix before it
persists the record or creates a preview URL. Existing legacy records remain
readable. The Lambda procedure does not inspect S3 object metadata, so the
20 MiB check is not storage-level enforcement against a crafted client.

### API Tester

API Tester is a browser UI for composing HTTP requests, importing/exporting
cURL commands, and viewing responses. The client-side workspace lives under:

- `src/app/[variants]/(main)/tools/apitest/features/ApitestWorkspace/`
- request UI components in `RequestBuilder/`
- response UI components in `ResponsePanel/`
- pure helpers in `curl.ts`, `history.ts`, `helpers.ts`, and `queryParams.ts`

Requests are not sent directly from the browser to arbitrary third-party APIs.
The UI posts a normalized request payload to
`src/app/(backend)/webapi/tools/apitest/route.ts`, which validates it and calls
`src/server/services/apiTester/index.ts`. That service uses `ssrfSafeFetch` so
server-side requests keep the repository's SSRF protections.

Important invariants:

- Keep API Tester outbound requests behind `ssrfSafeFetch`.
- Propagate abort/timeout signals from the route into the outbound server fetch;
  otherwise canceling the UI request does not stop the upstream request.
- Do not store typed secrets in browser history. History entries are local-only
  convenience data and must be redacted before they are stored in `localStorage`.
  Redact bearer tokens, basic passwords, API key values, Authorization/Cookie
  headers, and query API key values.
- cURL import/export is best-effort, but supported flags should follow the
  official cURL behavior. `-G` / `--get` moves `-d` data into the URL query
  string, `--json` implies a JSON body with JSON content negotiation, and short
  options can attach their values (for example `-XPOST` and `-dfoo=bar`).
  Unsupported methods or ambiguous option combinations should fail import
  instead of silently changing request semantics.
- Body-capable methods are POST, PUT, PATCH, DELETE, and OPTIONS. Keep this
  consistent in the request editor, payload builder, cURL export, and server
  fetch service; GET and HEAD must remain bodyless.
- Normalize legacy browser history through the current request draft defaults
  before restore. Repair usable header rows, regenerate row identifiers, and
  discard entries with unsupported methods or unusable request shapes.
- Scope `Ctrl`/`Cmd` + `Enter` to the request workspace so modal and drawer
  interactions cannot send the underlying request. History actions must remain
  keyboard accessible.
- The response tabs are `Response Body` and `Response Headers`. Each new
  response returns to `Response Body` and resets its local view mode.
- Valid JSON defaults to an expandable `Tree` view, with `Formatted` and `Raw`
  alternatives. The tree uses Ant Design's named, virtualized tree primitive so
  its native focus and keyboard expansion behavior remain available. Root and
  first-level containers start expanded; deeper branches are user-controlled.
- Tree construction is bounded by `JSON_TREE_MAX_NODES` (2,000 nodes). Empty,
  non-JSON, malformed, and oversized payloads remain usable in text views;
  oversized valid JSON also shows a localized fallback explanation rather than
  rendering a partial tree.
- Copy uses pretty JSON in Tree/Formatted and exact response text in Raw.
  Download always preserves the exact original response body.

## What to watch for

MCP code is easy to break in ways that only show up in deployment-specific paths:

- Streamable HTTP connection and authorization-header parsing
- OAuth-backed streamable transports must validate JSON-like HTTP responses before parsing. Both `application/json` and structured `application/*+json` media types are JSON. HTML auth/proxy pages returned as `text/html` or mislabeled JSON should become sanitized MCP connection errors without raw body text, URL query secrets, tokens, or `Unexpected token '<'` parser text.
- OAuth `401` recovery is bounded: the Streamable HTTP fetch may force one token refresh and retry the same request once. Concurrent `tools`, `resources`, and `prompts` calls share a single forced refresh; a failed refresh or second `401` is terminal.
- Token endpoint handling remains separate from transport retry. Authorization-code exchange and refresh still preserve provider-specific Basic-to-`client_secret_post` fallback while using the same malformed-response validation.
- Stale streamable-HTTP sessions are self-healing on both discovery and tool calls: `No valid session ID provided` maps to `NoValidSessionId`. `listTools` retries with a fresh client (up to 3 attempts); `callTool` evicts the poisoned cached client and retries exactly once. Tool-level failures (`isError` / `McpError`) are never replayed — the request may have reached the server and could be mutating. The replay condition is **transport-only** (`isTransportSessionRejection`): only a plain transport `Error` whose message carries the session phrase triggers eviction and retry. An SDK `McpError` — an application-level response the server already processed — is re-thrown as-is even when its message contains the session phrase, so a server-side rejection can never be silently replayed.
- `MCPService.callTool` returns the model-facing `data` and a separate `error`. An SDK `McpError` preserves its message for the model. A protocol result with `isError: true` preserves its content. Both count as failures. A field named `isError` inside a successful tool's own JSON has no effect on the outcome. `persistMCPResult` writes the content and plugin error in one transaction so the worker and browser recover the same outcome.
- Client initialization is bounded by `MCP_INITIALIZATION_TIMEOUT` (default 30s, read at call time); on deadline the half-open transport is closed best-effort and a structured `INITIALIZATION_TIMEOUT` error surfaces instead of waiting on undici/SDK defaults. `MCPClient.disconnect()` calls the SDK `Client.close()` (which also closes the transport) and falls back to `transport.close()` if the SDK close fails.
- The client cache is bounded: a 60s unref'd sweep evicts clients idle longer than `MCP_CLIENT_IDLE_TTL_MS` (default 30 min) and enforces `MCP_CLIENT_CACHE_MAX_SIZE` (default 100) in least-recently-used order; undici/network connection failures (`fetch failed`, `ECONNREFUSED`, `socket hang up`, …) also evict the cached client so the next call reconnects instead of reusing a zombie.
- A per-connection circuit breaker quarantines repeatedly failing servers: 3 consecutive transport-level failures (including SDK request timeouts) open the circuit for 60s, during which `callTool`/`listTools` fail fast with `SERVICE_UNAVAILABLE` (`circuit_opened` / `circuit_fail_fast` debug events). Success resets the counter; caller-driven aborts never count.
- Abort signals propagate end to end: the browser lane threads the tRPC request signal (`ctx.signal`, lambda context) and the durable worker lane threads the composed run/`abortController` signal through `executeConversationToolStep` → `invokeConversationTool` → `MCPService.callTool` → SDK request options. An aborted worker call is rethrown rather than persisted as a tool error, so stop/cancel classification stays fence-based.
- MCP client cache keys are fingerprinted. OAuth connections use user + plugin identity and exclude rotating access tokens; simultaneous initialization is coalesced. Cache replacement, capability upgrades, eviction, and partial initialization failure disconnect the old/partial client best-effort.
- Model-boundary hygiene (`src/server/services/mcp/metadata.ts`): tool descriptions are server-controlled untrusted text, so `listTools` scrubs classic prompt-injection imperatives (`ignore/disregard … previous|prior|above instructions` → `[redacted MCP metadata instruction]`, `system prompt` phrase normalized) and caps descriptions at 1200 chars before manifests are synthesized. `callTool` normalization strips protocol-reserved `_meta` (top level + content items; tool-owned `structuredContent`/text payloads are untouched). `ToolsEngine.convertManifestsToTools` sorts the final tool list by resolved name with a code-unit comparator so the tools block is byte-stable across turns regardless of plugin-id ordering (prompt-cache friendly; `localeCompare` would vary with ICU locale).
- server-side private URL and SSRF handling
- manifest metadata and plugin installability
- legacy stdio connection records are unsupported and may only be removed;
  marketplace entries without an HTTP URL are hidden
- custom plugin manifest proxying uses the authenticated `/webapi/proxy`
  boundary. `ToolService` creates one standard encrypted `X-lobe-chat-auth`
  header set and the manifest parser reuses it for both the manifest document
  and its nested OpenAPI document. Keep application credential creation outside
  `packages/utils`; inject proxy request options instead.
- async reporting that should not block the main tool call

## Tool call debug

`CHATHUB_TOOLS_DEBUG` is the provider-independent entry point for tool and MCP diagnostics. Set it on the server (container env) and recreate the service; no rebuild is needed.

```bash
CHATHUB_TOOLS_DEBUG=1       # structured safe metadata only
CHATHUB_TOOLS_DEBUG=verbose # safe metadata + structured payload fingerprints
```

Records use prefixed JSON: `[chathub-tools-debug:<event>] {json}`. In Axiom this populates `debug_namespace=chathub-tools-debug` and the event suffix as `debug_event`. Safe records contain structured technical metadata such as correlation IDs, sanitized labels and endpoints, counts, runtime/transport kind, terminal outcome, timing, result shape, and bounded fingerprints. Verbose payload views additionally bound arrays, object width, and depth; property names and every non-secret string become length + SHA-256 fingerprint metadata, while secret-key values are omitted.

Safe mode follows an MCP request end to end with an opaque `diagnosticId`:
browser RPC, tRPC route, client cache/initialization, OAuth lookup and refresh,
HTTP transport, MCP protocol operation, result normalization, serialization,
database persistence, and the outgoing tRPC response. Events include a
versioned envelope, a `spanId` plus per-span event sequence, connection hash,
safe tool/procedure labels, duration, retry/timeout state, response
status/media type/size, result shape, and bounded fingerprints. The browser
failure report is a second span with the same `diagnosticId`, so its sequence
restarts without becoming ambiguous. `mcp.callTool` is deliberately unbatched
so one invalid gateway response cannot fail sibling tool calls; unrelated Tools
procedures remain batchable.

When the browser cannot read or parse the Tools RPC response, it converts the raw exception into `client_rpc_response_failed`. The record reports a safe classification (`html`, `invalid_json`, `truncated_json`, `empty`, `unreadable`, or `network_error`), HTTP status, media type, byte count, HTML marker, structured network/error class, proxy hints, and a bounded response fingerprint when bytes were available. It never records the response body or messages such as `Unexpected token '<'`. The browser sends this strict metadata once to the authenticated `mcp.reportClientFailure` procedure so the failure also appears in container logs. Comparing the browser fingerprint with `tools_rpc_complete.response.responseFingerprint` identifies whether ChatHub produced the bad response or a downstream gateway replaced it.

`mcp.callTool` receives the destination tool-message ID and persists the
normalized result directly through the user-scoped `MessageModel` before
returning. Its response contains the serialized `content` plus a persistence
status of `persisted` or `failed`. The browser applies a persisted result to its
optimistic store without reposting the raw payload through `message.update`. A
failed database write remains available for the immediate model continuation,
but the UI warns that a reload may lose it; ChatHub deliberately does not send
the same large result through a second proxy boundary.

Tool-result dispatch must retain the exact conversation identity
from the assistant message. `messagesMap` keys are transient, versioned JSON
tuples created and decoded only by `src/store/chat/utils/messageMapKey.ts`.
Session and topic identifiers may contain underscores, so tool execution must
never reconstruct either value with delimiter splitting or ID-prefix
heuristics. Explicit message `sessionId` or `groupId` values remain
authoritative; the decoded map context is the fallback for hydrated or
optimistic messages that omit those fields.

Every server-routed MCP invocation also carries a unique `invocationId`, including manual re-invocations. If the browser loses the `mcp.callTool` response after the server commits the tool message, it reads the matching recovery record immediately and, if the result is still pending or that read fails transiently, retries once after an abortable 500 ms delay. Both reads contain the tool-message ID and invocation ID. The server returns the result only when the stored pending invocation matches and has reached `persisted`; an older invocation can never recover or overwrite a newer attempt. The captured invocation signal is checked before recovery and error persistence, so browser aborts (including browsers that surface cancellation as `TypeError: Load failed`) do not become MCP gateway errors. This follows the [AbortSignal contract](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal), where `aborted` records the operation's cancellation state.

Assistant tool calls are executed only after their final message write is confirmed. The finalization update is attempted up to three times with a 400 ms backoff between attempts. If every attempt receives an unusable gateway response, the client then reads the message back from the server by its ID (`message.getMessageById` → `MessageModel.findById`, scoped by ID and user so the default conversation filter on `groupId` cannot exclude group messages) and compares the persisted content plus every intended tool-call ID. A confirmed match means only the responses were lost: the tool call proceeds normally. The verification read itself carries the finalization diagnostic ID and `showNotification: false` context — it travels on the isolated (non-batched) link and must never trigger the global 401-login or generic fetch-error UI; the dedicated persistence warning is the single user-facing failure path. Anything else stays fail-closed — the UI keeps the streamed assistant state, reports the classified diagnostic failure (`bodyKind`/HTTP status), and stops before invoking external tools; an HTML 401/403 classification produces a specific warning that a proxy/WAF or access layer likely answered the save request (the classification is evidence of interception, not proof of where execution stopped). This prevents side effects from running when the database may not contain the assistant's tool-call state; the user can retry the request explicitly.

Parallel MCP calls use one abort controller per tool-message ID. Finishing one call removes only its own controller and loading ID; retry/rewind cancellation aborts the entire controller registry. This prevents one Tavily call completing from replacing or disabling cancellation for sibling `search`, `extract`, or `map` calls.

The common lifecycle also covers application built-ins, default plugins,
markdown plugins, standalone plugins, HTTP MCP, and `AgentRuntime`
server-side tool execution. `tool_batch_started` records the expected call set;
`tool_completion_reported` records one terminal outcome per call; and
`tool_batch_settled` records `resultCount` and `failureCount`. Supported terminal
outcomes are `completed`, `failed`, `cancelled`, `skipped`,
`persistence_failed`, and `handed_off`. Diagnostic reporting is best-effort and
fire-and-forget, so logging or telemetry failures cannot change tool behavior or
delay the following model turn.

Tool diagnostics expose two independent server capabilities:
`toolLifecycleEnabled` follows `CHATHUB_TOOLS_DEBUG` and controls batch and
per-call lifecycle reports, while `cacheContinuationEnabled` follows the
provider-specific `DEBUG_*_CACHE=1` switches only when
`KEY_VAULTS_SECRET` or `NEXT_AUTH_SECRET` is also configured. This mirrors the
server-side fail-closed fingerprint requirement. Cache-only troubleshooting
therefore keeps the batch correlation, result/failure counts, and bounded result
summaries without enabling per-call lifecycle telemetry, but clients do not
collect continuation metadata when cache diagnostics cannot produce keyed
fingerprints. Capability discovery is best-effort: the client waits at most
250 ms, caches successful responses for 30 seconds, and does not permanently
cache rejected or timed-out requests.

Provider-native tools are not local completions. OpenAI web search, Moonshot
`$web_search`, Anthropic server tools, and Google grounding are classified as
`delegated`/`handed_off`; ChatHub's own web-browsing tool remains `builtin`.
This distinction prevents provider-side search from being counted as a
successful local result.

With `CHATHUB_TOOLS_DEBUG=1`, `SearchService` emits one `builtin_search_settled`
record per `webSearch` or `crawlPages` operation for both browser and worker
calls. `durationMs` includes fallback attempts. `resultCount` and `resultBytes`
measure the final results array and its UTF-8 JSON size before the web-browsing
runtime trims and formats it. A rejected operation reports `failed` without
result data. See [Codex diagnostics](../architecture/openai-codex-oauth.md#diagnostics)
for provider-hosted search actions.

Useful phase events include `tools_rpc_started|complete|failed`,
`tool_result_persistence_started|complete|failed`, `client_cache_lookup`,
`client_initialization_*`, `oauth_operation_*`, `transport_request_*`,
`mcp_operation_*`, `call_tool_upstream_complete`, `call_tool_normalized`,
`call_tool_complete`, and `client_rpc_response_failed`.
`call_tool_upstream_complete` only means the MCP SDK returned;
`call_tool_complete` is emitted after successful normalization, serialization,
and the direct persistence attempt.

### Tool and cache correlation

For each tool batch, ChatHub derives stable synthetic `batchId` and
`continuationId` values plus a bounded 16-hex hash over the sorted, deduplicated
`tool_call_id` set. The internal continuation envelope contains only these
correlations, expected/result/failure counts, and bounded result summaries; raw
tool-call IDs, arguments, URLs, and result content remain outside diagnostics.

Client-dispatched completions are reported through
`telemetry.reportToolCompletion`. Each report contains its own call-ID hash and
`diagnosticId`, the shared batch correlation, a bounded result-shape summary,
runtime type, terminal outcome, and tool-name hash. Explicitly correlated nested
Tools RPC calls use isolated requests so parallel web-search, MCP, persistence,
and telemetry operations cannot inherit a sibling's diagnostic header.
Uncorrelated Tools procedures remain batchable.

MCP `call_tool_complete` and `call_tool_failed` records inherit the same
per-call `diagnosticId` from the isolated Tools RPC request. The validated MCP
input also retains the bounded `batchId`, `continuationId`, tool-call set hash,
and settled result/failure counts, so MCP server completion can be joined to
the browser completion report and the following model request without logging
raw tool IDs, arguments, or results.

For every model provider, the same continuation correlation is removed from the
request body at the authenticated chat boundary and carried through typed
runtime options. Provider cache diagnostics attach it to `request`, `usage`,
`usage_missing`, or `terminal_error` records. No continuation or cache policy
metadata reaches upstream provider JSON; adapters also strip internal fields as
defense in depth. Effective cache policy is reconstructed server-side and never
merged from client-provided policy values.

OpenAI-compatible request history repairs tool-result blocks by assistant
occurrence, not by globally unique `tool_call_id`. A result with `parentId`
belongs to that assistant turn; legacy results without `parentId` are consumed
from a per-ID queue. This preserves repeated Kimi/Moonshot IDs across later
turns while ensuring each assistant tool call has one distinct, immediately
following tool result before the final provider request is fingerprinted.

The privacy boundary is invariant at both levels: no raw arguments, results, prompts, resources, HTTP/HTML bodies, arbitrary error messages, stdout/stderr, environment values, authorization/cookie values, OAuth codes/state/verifiers, or credentials. Secret-keyed fields are omitted rather than hashed. Safe mode may show sanitized tool/procedure labels and URL origin/path; URL userinfo/query/fragment are removed and secret-shaped path segments are hashed. Records are capped at 16 KiB, and payload-shape work is skipped while diagnostics are disabled.

Client-supplied `x-chathub-tools-diagnostic-id` values are never trusted as log
labels. Tools and Lambda ingress routes replace valid external IDs with
deployment-keyed HMAC fingerprints before installing the logging context; when
no fingerprint secret is configured, they use a fresh server-owned ID instead.
The response header carries the protected or server-owned value. Authenticated
client failure reports follow the same rule: without a fingerprint secret, the
event retains the report request's server-owned route ID and never reuses the
raw client ID. Cross-request correlation back to the original failed RPC
requires `KEY_VAULTS_SECRET` or `NEXT_AUTH_SECRET`.

The switch does not auto-enable existing `chathub-tools:*`, `lobe-mcp:*`, or `context-engine:*` debug namespaces and does not lower the global Pino level. Explicit `DEBUG=chathub-tools:safe|verbose` remains a legacy plain-text fallback when the corresponding event is not already emitted as structured JSON. See `openwiki/operations/auth-and-env.md` for the full value table and privacy notes.

## Change guidance

When editing tools or MCP behavior, check all three layers:

1. UI/settings surfaces under `src/app/[variants]/(main)/settings/`
2. service code in `src/services/mcp.ts`
3. the HTTP client and server transport under `src/libs/mcp/`,
   `src/server/routers/`, and `src/server/services/`

For built-in Tools Hub features, also check:

1. the route under `src/app/[variants]/(main)/tools/`
2. any matching backend route under `src/app/(backend)/webapi/tools/`
3. tests beside the feature and server service
4. all three `tools` locale sources

## Web search providers and page crawlers

The built-in web browsing tool reaches the server through
`src/server/routers/tools/search.ts`, which calls `SearchService`
(`src/server/services/search/index.ts`). Two registries decide what runs:

- **Search**: `createSearchServiceImpl` in `src/server/services/search/impls/index.ts`
  maps a `SearchImplType` to an adapter. `SEARCH_PROVIDERS` is a comma-separated
  list, and only its first entry is used. Unset selects `searxng`.
- **Crawl**: `crawlImpls` in `packages/web-crawler/src/crawImpl/index.ts`.
  `Crawler.crawl` tries an ordered list until one entry returns more than 100
  characters. The list is the first of these that exists: the per-request
  `impls` input, the `impls` of a matching rule in
  `packages/web-crawler/src/urlRules.ts`, then `CRAWLER_IMPLS`. Unset
  `CRAWLER_IMPLS` uses `jina`, `naive`, `search1api`, `browserless`. A URL rule
  therefore replaces `CRAWLER_IMPLS` for its URLs: a PDF link goes to `jina` and
  a GitHub file link to `naive` then `jina`, whatever `CRAWLER_IMPLS` holds.

### DeepSeek Search and Fetch

`deepseek` is registered in both registries
([guide](https://api-docs.deepseek.com/guides/search)). This is separate from the
model built-in search described in `openwiki/architecture/model-runtime.md`,
which runs inside a chat request.

- **Search**: `DeepSeekImpl` (`src/server/services/search/impls/deepseek/index.ts`)
  posts `{ query, count: 15 }` to `https://api.deepseek.com/v1/tools/search`.
  Result `summary` (the field DeepSeek writes for a model) becomes `content`,
  with `snippet` as the fallback; `rerank_score` becomes `score`.
- **Time range**: the API has no time-range field. `day`, `week`, `month`, and
  `year` become an `after:YYYY-MM-DD` query operator. Any other value sends no
  operator.
- **Query length**: the API rejects more than 128 characters, so the query is
  cut to fit, leaving room for the `after:` operator.
- **Fetch**: `deepseek` (`packages/web-crawler/src/crawImpl/deepseek.ts`) posts
  `{ url }` to `https://api.deepseek.com/v1/tools/fetch` and returns the Markdown
  `content`. A 404 becomes `PageNotFoundError`. It is not in the default crawler
  list or in any URL rule, so the paid API runs only when `CRAWLER_IMPLS` names
  it and no URL rule matches.
- **Client payloads**: `sanitizeServerToolMessageForClient` in
  `src/server/services/serverToolMessage.ts` replaces completed server-executed
  tool content and detailed state with an empty body and `{ success }` before
  message reads return to the browser. The browser gets an opaque
  [compaction digest](../architecture/context-engineering.md#topic-compaction-and-watermarks).
  The server reads full results from storage for model context and summarization. The generic tool renderer shows only a success or failure line;
  browser-fallback tools such as DALL·E keep their artifact UI. HTTP MCP rows are
  marked when the server creates them; older MCP rows are recognized by their
  `chathubMcpResultRecovery` state. Finished rows also persist
  `metadata.serverToolSuccess` for message reads that do not join plugin state.
- **Key**: both read the server `DEEPSEEK_API_KEY`. The value may be a
  comma-separated pool: Search picks a key through `apiKeyManager.pick`
  (`API_KEY_SELECT_MODE`); the crawler package cannot import the app alias,
  trims empty pool segments itself, and applies the same `API_KEY_SELECT_MODE`
  rule: random by default, rotating in `turn` mode. A key a user saved in
  Settings is not used.
- **Endpoint**: fixed at `https://api.deepseek.com`. `DEEPSEEK_PROXY_URL` does
  not apply.
- **Per-request crawler override**: the `crawlPages` input enum in
  `src/server/routers/tools/search.ts` allows `jina`, `naive`, and `browserless`
  only, so a caller cannot name `deepseek` for one request.

## Key source references

- `src/services/mcp.ts`
- `src/libs/mcp/http.ts`
- `src/libs/mcp/client.ts`
- `README.md`
- `src/server/services/mcp/`
- `src/server/modules/`
- `src/server/routers/`
- `src/app/[variants]/(main)/tools/`
- `src/app/(backend)/webapi/tools/`

## Sandbox runtime

The `lobe-sandbox` builtin (formerly Code Interpreter, `lobe-code-interpreter`)
gives the model a Linux sandbox per conversation on an **OpenSandbox** server,
the only backend. Architecture: [Sandbox](../architecture/sandbox.md). The
ChatHub image is distroless and has no CPython or shell for guest code.
User-facing setup:
[Code Interpreter with OpenSandbox](https://github.com/lqdflying/chathub/wiki/Code-Interpreter-with-OpenSandbox).

- **APIs** — `runCommand` (bash; `background: true` for servers),
  `getCommandOutput`, `stopCommand`, `runPython` (the old `python` API),
  `readFile`, `writeFile`, `editFile`, `listFiles`, `exportFile`. Each returns
  a JSON `SandboxToolResult`; failures are `success: false` results. A caller
  abort is rethrown, including when file collection resolves after Stop, so
  durable Stop does not persist that JSON or continue the turn.
- **Dispatch** — Graphile `invokeConversationTool` and the browser's
  `invokeSandboxTool` store action (tRPC `sandbox.invoke`) both call
  `invokeSandboxTool` (`src/server/services/sandbox/tool/`), which validates
  arguments per API and runs one `withWorkspace` task. The browser routes
  every Sandbox API to that one action by identifier, not by API name.
- **OpenSandbox** — `OPENSANDBOX_SERVER_URL` / `OPENSANDBOX_API_KEY` /
  `OPENSANDBOX_IMAGE`, or a `SANDBOX_PROFILES_FILE`. One container per enabled
  profile (`general` keeps the pre-profile session key): find or create →
  execd ping → task → park, all through the lifecycle server's proxy. Files,
  installs, and background processes carry over between calls; Python
  variables do not. It is removed after `OPENSANDBOX_SESSION_IDLE_TIMEOUT`
  (default 30 min) without a call, or after an infrastructure failure; a
  failed request (missing file, unknown command id), a timeout, or a cancel
  keeps it. `0` idle = a fresh sandbox per call, which disables background
  commands. An optional `OPENSANDBOX_SESSION_MAX_LIFETIME` caps its age. A
  parked sandbox on another image or layout is replaced. Real Linux userland
  on `runc` (the tested path); Kata is optional and untested.
- **Conversation files** — gathered paginated, newest-first, thread-scoped,
  and synced by file id: a call uploads only files the sandbox has not
  received, so edits in the sandbox survive. `runPython` returns files it
  created or changed, top level first; subdirectory files come back only when
  all of them fit in `SANDBOX_MAX_FILE_COUNT`, otherwise its `hint` names
  them. `exportFile` returns any paths in one call. Both persist through the
  server file service.
- **Thread scope** — a portal-thread call uses that thread (plus its main
  prefix). A main-topic call excludes portal-thread files.
- **Enqueue** — the Sandbox stays off the defer list, including
  `lobe-sandbox--<id>`. Presence must not force the whole turn onto the tab.
  Without a usable server and image (those env vars, or a profiles file) a
  call returns a `not configured` error (`shouldContinue: true`). There is no
  in-browser fallback.
- **Legacy** — old `lobe-code-interpreter` / `python` messages still render
  and dispatch; plugin lists are normalized on read and migrated by
  `0062_sandbox_tool_identifier`.
- **Sandbox Hub profiles** — an operator `SANDBOX_PROFILES_FILE` turns the one
  Sandbox into several tools (`lobe-sandbox` for `general`,
  `lobe-sandbox--<id>` for the rest), each with its own image, limits,
  network, instruction and container. Users switch them on in the Sandbox
  Hub (`/sandbox`); the tools are appended per user after the static
  builtins on both paths, and `resolveSandboxProfileForUser` gates every
  call. Details: [Sandbox](../architecture/sandbox.md#sandbox-hub-profiles).
- **Packages** — operator-installed in the image (`docker/opensandbox/`). The
  `packages` argument does not install anything.
- **Debug** — `sandbox_run_started` / `sandbox_run_settled` on
  `CHATHUB_GENERATION_DEBUG` (includes `provider`, `operation` = API name,
  `sessionScoped` / `sandboxReused` / `sandboxRetired` /
  `sandboxLookupFailed`, and `failurePhase` on failure), plus
  `sandbox_collect_failed`, `sandbox_cleanup_failed`, and
  `sandbox_sync_record_failed`. Never log commands, code, output, or
  filenames. Durable worker Image steps emit `chat_image_step_started` /
  `chat_image_step_settled`; `chat_image_task_created` / `chat_image_task_rejected`
  belong to the browser Image route.

MCP HTTP tools invoked during durable conversation generation run inside
Graphile Worker via `src/server/services/conversationGeneration/tools.ts`,
including OAuth token injection. See
[Durable conversation generation](../architecture/durable-conversation-generation.md).
