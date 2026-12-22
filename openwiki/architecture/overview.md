# Architecture Overview

ChatHub is structured as a Next.js application plus a set of workspace packages that concentrate provider logic, context shaping, model metadata, and utility behavior. The repo intentionally separates runtime concerns from UI concerns so provider behavior can be reused across the app, server modules, and tests.

## Main layers

### App layer (`src/`)

The `src/` tree contains the user-facing app, server modules, services, stores, and UI features. High-signal areas include:

- `src/server/modules/ModelRuntime/index.ts` — resolves per-provider credentials and initializes the runtime
- `src/services/chat/contextEngineering.ts` — builds the final message list that gets sent to the provider
- `src/services/mcp.ts` — discovers and invokes MCP tools
- `src/envs/llm.ts` — provider environment configuration schema
- `src/server/services/rag` — dedicated embedding-provider resolution and adapters
- `packages/database/src/models/chunk.ts` — account-scoped pgvector retrieval

### Shared packages (`packages/`)

The monorepo packages hold reusable logic. The main ones for understanding chat behavior are:

- `packages/model-runtime` — provider adapters, OpenAI-compatible streaming, and model/runtime abstractions
- `packages/context-engine` — processor pipeline for message rewriting, tool handling, and placeholder resolution
- `packages/types` — shared chat/provider data contracts
- `packages/const` — app-wide flags and constants
- `packages/utils` — shared helpers used by both app and runtime code

## Product boundaries

The root README frames ChatHub as a self-hosted alternative to upstream LobeChat with the following product priorities:

- production-friendly Docker deployment
- PostgreSQL as the durable backing store
- built-in authentication
- a larger supported model/provider matrix
- extended tools and memory behavior for long conversations

These priorities explain why the codebase has both UI features and a substantial server/runtime surface.

### Runtime and storage boundary

ChatHub has one deployment architecture: a Next.js server backed by PostgreSQL.
The browser, mobile web view, and installed PWA are clients of the same server
APIs; none is a durable database host. The repository does not provide an
Electron runtime, PGlite, IndexedDB/Dexie persistence, desktop IPC, or a
browser-local service implementation.

Locking a phone, switching apps, or a short network drop can finish an in-flight
lambda query below HTTP 400, or with no HTTP status. That query still rejects
so client data hooks can retry, and it does not open the global Request failed
toast. A received status of 400 or above opens one card, including when the
body cannot be read. HTTP 401 uses the login redirect. A mutation keeps its
failure notification unless the caller set `showNotification` to false. The
production service worker sends same-origin `/trpc/` and `/webapi/` through
`NetworkOnly` ahead of Serwist's default cache, and lambda fetches use
`cache: 'no-store'`, so a bad GET is not replayed after the network returns.
`/api/` stays on the default cache.

The production client disables [Serwist's automatic online reload](https://serwist.pages.dev/docs/next/configuring/reload-on-online).
[SWR reconnect revalidation](https://swr.vercel.app/docs/revalidation) refreshes
mounted data reads. A one-time startup read retries on reconnect only if it
failed without a snapshot and the error allows retry. The original request
still rejects if the browser cannot load a notification module. Transient
query failures skip those imports entirely.

The plugin catalog uses a separate [tRPC link](https://trpc.io/docs/client/links/splitLink)
so the remote index cannot delay transcript and notebook reads. The message
list starts with fresh row measurements for each session and topic. Standard
desktop rows reserve space for hidden actions and mount the controls on first
pointer or keyboard interaction. Touch layouts, threads, groups, errors and
assistant tool calls keep their controls mounted immediately.

Topic selectors reuse the ID index and ordered lists for each immutable topic
array. Replacing that array invalidates the derived data. The next read also
refreshes time groups after local midnight or when the oldest entry in the
rolling week ages out. The token estimate uses raw messages and reuses the revision of each
unchanged transcript while typing. Keep store updates immutable so these
[memoized selectors](https://github.com/pmndrs/zustand/discussions/758) see edits.
The question navigator [reuses translated labels](https://react.dev/reference/react/useMemo)
as the active row changes.

`internal_dispatchMessage` updates the raw array for the target session and topic.
Readers add display metadata. The reducer [finds the row before entering Immer](https://immerjs.github.io/immer/performance/)
so streaming an assistant reply preserves the other row references and the
question navigator can reuse its previews.

Mobile navigation uses the browser pathname after mount. The server renders
the workspace without the bottom bar because [Next.js rewrites can change
the initial pathname](https://nextjs.org/docs/15/app/api-reference/functions/use-pathname#avoid-hydration-mismatch-with-rewrites).

**Design default:** new product behavior is **server-side** (tRPC, Graphile
Worker, `src/server/services/`). The browser is a **thin client** — render UI,
collect input, call APIs, stream results — not a scheduler or background
worker. Mounting client-side timers or pollers for product logic is an
anti-pattern; narrow browser-only paths (deferred tool lanes, streaming UX)
must be explicit and documented. See `.cursor/rules/architecture.mdc`
(*Browser/server split*).

Small browser preferences may still use `localStorage`, and browser-side model
provider requests remain available where explicitly supported. Those are not
alternate database or deployment modes. Old JSON exports from the retired
browser-local editions are accepted only at the import boundary described in
[Data Backup and Restore Internals](../operations/data-backup-and-restore.md).

## Account-aware assistant navigation

Assistant selection treats the URL as the navigation request and
`SessionHydration` as the only URL-to-store activation boundary.
`useSwitchSession` closes the portal and routes immediately without first
writing an account-owned assistant ID into Zustand. Inbox is always routable.
Other IDs are accepted only when the current canonical account scope has
verified user-state ownership and the initialized session list contains the
assistant.

Hydration waits for both verified ownership and session-list initialization
before activating a non-inbox URL. A valid current-account deep link then
updates the session, agent, and chat stores. A missing ID is normalized to
inbox only after the initialized list confirms the absence. Store-driven
inbox resets and verified account changes block the displaced URL value while
the throttled History API update settles, so a stale query cannot resurrect an
assistant after account invalidation. `nuqs` rate limiting uses
`limitUrlUpdates: throttle(50)` rather than the deprecated `throttleMs`
option.

If authenticated user-state bootstrap fails, the default or searched assistant
list and its mutation controls are replaced by one account-scoped recovery
alert. A request failure offers **Retry**; an owner mismatch or unresolved
signed-in identity offers **Sign in again**. Inbox remains available throughout
recovery. Desktop and mobile create-assistant controls use the same bootstrap
status from `authSelectors.assistantCreationStatus`. Header controls, the Inbox
welcome plus button, empty-list add buttons, and group action menus remain
hidden until account ownership is ready, while unrelated navigation remains
available. An open group-creation wizard closes and clears its open state if
readiness is lost. Every Inbox click advances a synchronous assistant-hydration
cancellation generation before routing to `session=inbox` or starting the
optional wide-layout new-topic action. `SessionHydration` binds a pending assistant
query to the generation at which it was observed and refuses to activate it
after cancellation, even while the throttled URL update is still pending.

Account-dependent settings tabs also remain on their loading boundary while the
authentication provider is unresolved. They render only after authentication
has loaded and the resulting user scope is ready, or show the existing scoped
recovery action after a confirmed bootstrap failure. Account-independent tabs
such as About remain available during authentication loading.

## Cross-store synchronization

Zustand stores are constructed synchronously when their modules are evaluated.
Cross-store actions must not create a static dependency cycle between store
constructors, because client-component imports also participate in server
prerendering and can evaluate an action before its lexical declaration is
initialized. When synchronization is needed only after asynchronous data
arrives, import the concrete target store module inside that success path
instead of importing a broad store barrel at module scope.

Any account-scoped synchronization deferred across an `await`, including a
dynamic import, must capture and revalidate the complete account epoch: the
canonical scope, ownership invalidation generation, owner-mismatch state, and
the source store's scope generation. Comparing only the scope string does not
reject same-scope invalidation or an A-to-B-to-A transition. Revalidate the
epoch after every asynchronous boundary and before mutating the target store or
marking the source store initialized. This preserves both module initialization
order and account ownership when a user transition races with data loading.

Epoch validation must preserve liveness as well as reject stale work. Every
generation used to invalidate a fetch callback must be read through a reactive
store subscription and included in that fetch's cache key. A reset can then
change the key and start a replacement request for the new epoch; reading a
generation imperatively only inside the callback can reject the old response
without ever scheduling its replacement.

Declarative fetches and imperative refreshes must also share one cache-key
contract. When an account-scoped key includes store generations, construct it
through a shared key builder and invalidate it with an account-epoch-scoped
predicate that matches the complete resource key shape. Mutating an older,
shorter key creates a separate SWR cache identity and does not revalidate the
active request.

## Account-owned chat-group membership

A row in `chat_groups_agents` is valid only when its `userId` matches both the
referenced `chat_groups.userId` and `agents.userId`. The database enforces this
with composite parent keys on `(id, userId)` and composite foreign keys from the
junction table. `ChatGroupModel` repeats the invariant at the authorization
boundary: membership reads join through an owned group, owned junction row, and
owned agent, while writes validate every referenced agent and group in one
transaction. Mixed-owner or missing identifier sets fail atomically rather than
being partially inserted or silently filtered.

Ordinary and template-based creation both use one authenticated
`ChatGroupModel.createWithMembers` transaction. Existing member IDs are
deduplicated and validated before the group is inserted. Template virtual
members then create their agent, session, and `agents_to_sessions` link inside
that same transaction, followed by all `chat_groups_agents` memberships. A
failure in any of these five tables rolls back the entire group. The client
prepares complete virtual-session payloads in memory, merges the initiating
account's default-agent settings, and sends one request.

Plural member removal follows the same set-level rule. The model rejects empty
or duplicate input, verifies the owned group and every requested owned
membership, performs one scoped `DELETE ... RETURNING`, and compares the
deleted count before commit. A missing, foreign, or wrong-group identifier
therefore leaves every requested membership unchanged.

Template creation still captures canonical account scope plus the session and
chat-group store generations. It revalidates them before post-commit refresh,
analytics, or navigation, so an account or generation change suppresses stale
UI effects. These client checks limit stale work, but the transaction and
PostgreSQL constraints remain authoritative.

## Change guidance

When making architectural changes, check whether they need to flow through all of these layers:

1. environment/schema changes in `src/envs/llm.ts`
2. server runtime initialization in `src/server/modules/ModelRuntime/index.ts`
3. provider adapter changes in `packages/model-runtime`
4. context shaping changes in `src/services/chat/contextEngineering.ts` and `packages/context-engine`
5. UI or settings surface changes in `src/app/[variants]/(main)/settings/provider/`

Knowledge Base embedding providers are intentionally outside the model-runtime
provider fallback chain. See [Knowledge Base and Vector RAG](knowledge-base-rag.md)
before changing file ingestion, vector storage, or semantic retrieval.

Topic and session generation now run as a PostgreSQL-backed durable worker
rather than a browser-orchestrated stream. Some installed tools still force
the connected tab to be the producer. See
[Claude-like background generation](claude-like-background-generation.md)
for the product contract, then
[Durable conversation generation](durable-conversation-generation.md) before
changing send/stop, tool continuation, or Graphile Worker bootstrap.

## Key source references

- `README.md`
- `package.json`
- `src/server/modules/ModelRuntime/index.ts`
- `src/services/chat/contextEngineering.ts`
- `src/services/mcp.ts`
- `packages/model-runtime/package.json`
