# OpenAI Codex OAuth (ChatGPT subscription)

Unofficial per-user ChatGPT / Codex login so OpenAI **chat** can use Plus/Pro
quota instead of a Platform API key. Official vendor docs only cover Codex
CLI / IDE / desktop. ChatHub copies the public Codex device-code client
(`app_EMoamEEZ73f0CkXaXp7hrann`) used by OpenClaw; it can break if OpenAI
changes that client or the Codex backend.

## Token sink

Do **not** store Codex tokens in `ai_providers.key_vaults`. That blob is
decrypted into the browser.

| Store | Contents |
| --- | --- |
| `openai_codex_oauth_tokens` | One row per `userId`. AES-GCM `KeyVaultsGateKeeper` ciphertext for access + refresh. `expiresAt`, `accountId`, optional email / plan, public `clientId`. Nullable `refreshLockId` / `refreshLockUntil` lease so only one worker redeems a given refresh token. |
| `oauth_handoffs` (`client: openai-codex-device`) | In-flight device-code state: `deviceAuthId`, `userCode`, `userId`, expiry. No tokens. |

Migrations `0058_openai_codex_oauth_tokens` and
`0059_openai_codex_oauth_refresh_lock`, plus
`scripts/migrateServerDB/ensureOpenAICodexOAuthTokens.cjs`.
The ensure helper must not re-add
`openai_codex_oauth_tokens_user_id_unique` when Drizzle already created
that constraint and its backing index: PostgreSQL then raises `42P07`
(`duplicate_table`), which is distinct from `42710` (`duplicate_object`).

## Login

tRPC `openaiCodex` (lambda, authed):

1. `startDeviceLogin` → `POST https://auth.openai.com/api/accounts/deviceauth/usercode`
2. UI shows `https://auth.openai.com/codex/device` + `user_code` (15 minutes)
3. `pollDeviceLogin` → `POST .../deviceauth/token`, then
   `POST https://auth.openai.com/oauth/token` (`authorization_code`,
   `redirect_uri=https://auth.openai.com/deviceauth/callback`, `code_verifier`)
4. JWT claim `https://api.openai.com/auth` → `chatgpt_account_id` (required)
5. `status` live-resolves the session. If resolve returns no session, status
   re-reads the store: a deleted row reports `connected: false` so Settings
   shows signed-out. A remaining row stays connected without usage. Then
   fail-soft `GET https://chatgpt.com/backend-api/wham/usage` (official Codex
   ChatGPT path) attaches 5-hour / weekly remaining when those windows exist.
   Usage HTTP errors do not disconnect.
6. `logout` deletes the token row; API key vaults are untouched

Refresh uses `grant_type=refresh_token` about five minutes before expiry.
The token POST **and** its response-body read share one `AbortSignal.timeout`
(8s, same budget as usage). Header timeout, body timeout, and transport
failure are transient: keep the row, use a still-valid access token, or throw
`OpenAICodexTransientRefreshError` if access already expired. After a
transient result, the same process remembers that refresh-ciphertext version
for one timeout window so queued `getStatus` callers do not start another
vendor redeem. Same-process `logout` still serializes on the in-memory user
lock, so it waits for the in-flight attempt only, not one timeout per waiter.
The 8s figure is per exchange, not an end-to-end Settings deadline (a
still-valid session may then spend another 8s on usage).
Before any vendor redeem, the worker must take a free refresh lease
(`refresh_lock_id` is null), then re-read the ciphertext. A held lease
stays exclusive through the token request, response-body read, and
credential write. `refresh_lock_until` is a liveness hint only: wall-clock
expiry does not let another worker steal the lease or redeem the same
refresh token. Same-process resolvers also take an in-memory per-user
lock; that map is not shared across Node workers.
Rotation and `invalid_grant` deletion are versioned on the stored refresh
ciphertext **and** the caller's `refresh_lock_id`. A stale owner that lost
the lease cannot delete or overwrite a newer login or an in-flight
successor. A later worker may redeem only after the owner releases
(persist, confirmed invalid delete, logout, or an explicit release of a
still-valid row). A crashed owner that never reaches `finally` leaves the
lease held; contenders keep a still-valid access token or throw
`OpenAICodexTransientRefreshError` instead of redeeming. User logout
clears a stuck row. HTTP 429/5xx, transport failures, and malformed 2xx
responses keep the row; if the access token is still valid, chat continues
on Codex, and if it has expired, resolve throws so chat cannot silently
use the Platform key.

## Server-only credential resolve

`resolveOpenAICodexChatPayload` overlays `{ authMode: 'codex-oauth', apiKey: accessToken, accountId, baseURL: https://chatgpt.com/backend-api/codex }` for provider `openai` when a live row exists **and** `purpose` is not `structured`.

Call sites:

- `src/app/(backend)/webapi/chat/[provider]/route.ts` (chat)
- `src/app/(backend)/webapi/models/[provider]/route.ts` (chat catalog)
- `src/server/services/conversationGeneration/credentials.ts` (`purpose: 'chat'` default; supervisor passes `structured`)

Image / TTS / STT / embedding routes and group-supervisor `generateObject`
keep the Platform key. Browser XOR payloads must not carry Codex tokens.
`isProviderFetchOnClient('openai')` is forced off while
`openaiCodexConnected` is true. Status queries are keyed by
`userStateScope` and use `verifiedAccountScope`.

A live Codex row is a credential even with no vault key and no `OPENAI_API_KEY`.

## Codex `/responses` contract

`LobeOpenAI` branches on `authMode === 'codex-oauth'`:

- `POST https://chatgpt.com/backend-api/codex/responses` (SSE only)
- Headers: `Authorization: Bearer`, `chatgpt-account-id`,
  `OpenAI-Beta: responses=experimental`, `accept: text/event-stream`,
  `originator: chathub`, `User-Agent: ChatHub`
- The body uses `store: false`, `stream: true`, `include: ["reasoning.encrypted_content"]`,
  optional `text.verbosity` / `reasoning.effort`, and function tools with `strict: false`.
- For `gpt-6.3-astra` and dated snapshots, `buildCodexResponsesPayload` combines system
  and developer text in order as the first `developer` message in `input`.
  [Astra places top-level instructions outside the cacheable prefix](https://developers.openai.com/api/docs/guides/prompt-caching),
  so the adapter omits `instructions` on this path, as the
  [Codex client does](https://github.com/openai/codex/commit/c9253c4977e485d6a098282ad583a6db9585d7ff).
  The default prompt uses the same leading message when no text is supplied.
  Other models keep the combined text in `instructions`.
- When `enabledSearch` is true, `buildCodexResponsesPayload` appends
  `{ type: "web_search", external_web_access: true }` even if there are no
  function tools. This follows [Codex live search](https://github.com/openai/codex/blob/rust-v0.154.0/codex-rs/core/src/tools/hosted_spec.rs).
  The subscription path bypasses the Platform adapter that adds search for API keys.

Live catalog: `GET .../codex/models?client_version=0.154.0` (pinned Codex CLI
version). Static fallback if the fetch fails.

The Codex adapter sends the same server-derived conversation key in
`session_id` and `prompt_cache_key` when available, independently of debug
logging. It ignores client-supplied cache keys. The body field follows the
[Codex Responses client](https://github.com/openai/codex/blob/main/codex-rs/core/src/client.rs).

## Diagnostics

`DEBUG_OPENAI_CACHE=1` connects the OAuth adapter to the shared
`model-cache-debug` request and usage events. Match them by `requestHash`.
The fingerprint covers the outgoing body, so it changes as the conversation grows.

`CHATHUB_OPENAI_CODEX_DEBUG=1` emits prefixed JSON
`[chathub-openai-codex-debug:<event>]`. The chat events include the keyed
`requestHash` when cache diagnostics supply it. `chat_request_started` reports
`requestBytes` for the serialized UTF-8 body and `webSearchEnabled` from the
outgoing tool list. `chat_stream_settled` records `firstTextMs` from the request
timer to the first nonblank output text delta and `reasoningTokens` from
`usage.output_tokens_details.reasoning_tokens`. Missing values stay absent.

The stream observer counts completed `web_search_call` items once across
completion events, finished items and terminal output. `webSearchCallCount`
includes calls with no action detail. `searchCount`, `openPageCount` and
`findInPageCount` count reported actions. A search action can contain multiple
queries. The observer never logs item IDs, queries, URLs or search results.

Other fields include HTTP status, media-type class, durations, SSE event counts and outcomes
(`ok` / `empty` / `failed` / `incomplete` / `unexpected_end` /
`parse_error` / `cancelled` / `error` / `pending` / `connected` /
`denied` / `live` / `missing` / `codex` / `platform` / `transient`).
`usage_fetch_settled` reports HTTP status and whether 5-hour / weekly windows were present. `chat_request_settled` `ok` is HTTP 200 only. `chat_stream_settled`
follows the Responses lifecycle (`onCompletion` / `onError` terminal
reason / cancel). Credentials, device
codes, emails, and prompt/response text are never logged. Platform
`DEBUG_OPENAI_CHAT_COMPLETION` / `DEBUG_OPENAI_RESPONSES` do **not** cover
this path — `LobeOpenAI.chat` bypasses the factory when
`authMode === 'codex-oauth'`.

## Key source references

- `src/server/services/openaiCodex/`
- `src/server/routers/lambda/openaiCodex.ts`
- `packages/model-runtime/src/providers/openai/codexResponses.ts`
- `packages/database/src/schemas/openaiCodexOAuth.ts`
