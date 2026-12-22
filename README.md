<img src="public/logo/chathub-full-banner.png" alt="ChatHub" width="600">

# ChatHub

> Self-hosted AI chat for Docker and PostgreSQL — a fork of [LobeChat](https://github.com/lobehub/lobe-chat) that grew into its own product.

**ChatHub 2.1** is this GA. 2.0 made the server keep working after you leave, gave Knowledge Base its own embedding keys, and dropped the desktop app. 2.1 replaces the Dify interpreter with Sandbox Hub, runs chat pictures on the durable worker, and ships the current model bank (GPT-6.3 Astra, StepFun Step 5, Xiaomi MiMo, xAI Grok, MiniMax M4).

**New in 2.1.5.** Organize knowledge in [assistant notebooks](https://github.com/lqdflying/chathub/wiki/Knowledge-Base-and-RAG), [queue follow-ups](https://github.com/lqdflying/chathub/wiki/Background-Conversation-Generation#queue-a-follow-up) while a reply runs, and [link skills to tools](https://github.com/lqdflying/chathub/wiki/Skills#link-a-skill-to-tools). Attach existing files to notebook pages to include them in retrieval.

To upgrade, pull `:latest` or `2.1.5`, restart ChatHub and let migrations run. If the Compose file still has a Dify `code-interpreter` service, remove it. The Sandbox tool runs only on an OpenSandbox server you operate beside ChatHub. [Release notes](https://github.com/lqdflying/chathub/releases/tag/v2.1.5) · [OpenSandbox setup](https://github.com/lqdflying/chathub/wiki/Code-Interpreter-with-OpenSandbox) · [Wiki](https://github.com/lqdflying/chathub/wiki)

---

## What 2.1 changed

**Sandbox Hub is the interpreter.** Each profile is its own image, network, and instruction. Admins set environment variables and secret files. A profile can mount one persistent folder per user. Background jobs keep running after you leave. Persistent folders need `opensandbox/server:release-1.1.0` or later. [Code Interpreter with OpenSandbox](https://github.com/lqdflying/chathub/wiki/Code-Interpreter-with-OpenSandbox)

**Chat pictures follow the turn.** In-chat Image generation runs in the durable worker, including after you switch topic. OpenAI Image is a separate managed provider: set `OPENAIIMAGE_API_KEY` (optional `OPENAIIMAGE_PROXY_URL`). The catalog is only `gpt-image-2`. It does not use `OPENAI_API_KEY` or the OpenAI-compatible gateway. A saved `openaicompatible` / `gpt-image-2` choice resolves to OpenAI Image the next time you generate. [Image Generation](https://github.com/lqdflying/chathub/wiki/Image-Generation)

**The model bank is the 2026 set.** OpenAI and OpenAI Compatible lead with GPT-6.3 Astra, GPT-6.2 Astra, and GPT-6.1 Sol. StepFun Step 5, Xiaomi MiMo, xAI Grok 4.7, and MiniMax M4 are built-in providers. DeepSeek can search from the model or as its own search-and-crawl provider. [Model Providers](https://github.com/lqdflying/chathub/wiki/Model-Providers)

**Settings shows what the key can spend.** Balance & usage covers DeepSeek, Moonshot, Zhipu, MiniMax, StepFun, OpenAI, Anthropic, and xAI. OpenAI can also sign in with ChatGPT and show the Codex 5-hour and weekly windows for chat. Images and embeddings still need a Platform key. [Model Providers](https://github.com/lqdflying/chathub/wiki/Model-Providers) · [ChatGPT Codex Subscription](https://github.com/lqdflying/chathub/wiki/ChatGPT-Codex-Subscription)

**Memory dream runs on the server.** Dynamic assistant memory updates on a UTC schedule in Graphile, as dated cards you can keep or regenerate. Compact stays under Chat Preference. No browser has to stay open. [Memory and Context Compaction](https://github.com/lqdflying/chathub/wiki/Memory-and-Context-Compaction)

| | ChatHub 2.0 | ChatHub 2.1 |
| --- | --- | --- |
| Interpreter | Dify Code Interpreter sidecar | Sandbox Hub on OpenSandbox |
| Chat images | Compatible `gpt-image-2` | Durable worker; managed OpenAI Image |
| Lead models | GPT-5.x | GPT-6.3 Astra, Step 5, MiMo, Grok, M4 |
| Spend | Token popover | Provider balance cards and Codex windows |
| Assistant memory | Fixed cards and dynamic rollups | Server memory dream with dated cards |

Leave is not Stop, dedicated Knowledge Base embeddings, Docker + PostgreSQL only, credentials login, Tools Hub, and MCP OAuth stay as they were in 2.0. The map is [wiki Home](https://github.com/lqdflying/chathub/wiki).

---

## Quick Start (Docker Compose)

```yaml
services:
  chathub:
    image: docker.io/lqdflying/chathub:latest
    depends_on:
      chathub-db:
        condition: service_healthy
    environment:
      - DATABASE_URL=postgres://user:password@chathub-db:5432/postgres
      - DATABASE_DRIVER=node
      - KEY_VAULTS_SECRET=<your-secret>
      - NEXTAUTH_SECRET=<your-secret>
      - NEXTAUTH_URL=https://your-domain.com
      # LLM API keys — see Model Providers in the wiki
      # OPENAI_API_KEY=...
      # Managed OpenAI Image (fixed gpt-image-2 catalog, server-only key):
      # OPENAIIMAGE_API_KEY=...
      # OPENAIIMAGE_PROXY_URL=https://api.openai.com/v1
      # ANTHROPIC_API_KEY=...
      # OPENAICOMPATIBLE_API_KEY=...
      # OPENAICOMPATIBLE_PROXY_URL=https://your-host/v1
      # XAI_API_KEY=...
      # Dedicated Knowledge Base embeddings (all three required to index):
      # RAG_EMBEDDING_PROVIDER=openai
      # RAG_EMBEDDING_MODEL=text-embedding-3-small
      # RAG_EMBEDDING_API_KEY=...
      # Optional: FEATURE_FLAGS=-durable_conversation_generation
      # Optional Sandbox tool, on an OpenSandbox server you run separately:
      # OPENSANDBOX_SERVER_URL=http://opensandbox:8090
      # OPENSANDBOX_API_KEY=<your-opensandbox-api-key>
      # OPENSANDBOX_IMAGE=chathub-sandbox:2
    ports:
      - '3210:3210'

  chathub-db:
    image: pgvector/pgvector:pg16
    environment:
      POSTGRES_USER: user
      POSTGRES_PASSWORD: password
      POSTGRES_DB: postgres
    volumes:
      - ./data/postgres:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U user -d postgres']
      interval: 5s
      timeout: 5s
      retries: 5
```

The Sandbox tool needs an OpenSandbox server and the `docker/opensandbox` image built on its host; leave the `OPENSANDBOX_*` variables unset if you do not need it. Migrations run on startup. Upgrades, volumes, and 1Panel env files: [Docker Deployment and Upgrades](https://github.com/lqdflying/chathub/wiki/Docker-Deployment-and-Upgrades).

---

## Authentication

Auth is required. Set at least one of `NEXT_PUBLIC_ENABLE_NEXT_AUTH`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, or `AUTH_TOKEN`.

```env
NEXT_PUBLIC_ENABLE_NEXT_AUTH=1
NEXT_AUTH_SECRET=<your-secret>
NEXT_AUTH_SSO_PROVIDERS=credentials
AUTH_CREDENTIALS_USERNAME=admin
AUTH_CREDENTIALS_PASSWORD=your-strong-password
# Optional: AUTH_TOKEN=...          (also API Bearer)
# Optional: AUTH_SESSION_MAX_AGE_DAYS=7   (default 30)
```

Combine with OAuth: `NEXT_AUTH_SSO_PROVIDERS=credentials,github`. Details: [Authentication](https://github.com/lqdflying/chathub/wiki/Authentication).

---

## LLM provider environment variables

| Provider | Env |
| --- | --- |
| OpenAI (GPT) | `OPENAI_API_KEY` |
| OpenAI Image | `OPENAIIMAGE_API_KEY` + optional `OPENAIIMAGE_PROXY_URL` (default `https://api.openai.com/v1`) |
| Anthropic (Claude) | `ANTHROPIC_API_KEY` |
| Google (Gemini) | `GOOGLE_API_KEY` |
| Moonshot (Kimi) | `MOONSHOT_API_KEY` + optional `MOONSHOT_PROXY_URL` |
| MiniMax | `MINIMAX_API_KEY` |
| Xiaomi MiMo | `MIMO_API_KEY` + optional `MIMO_PROXY_URL` |
| StepFun | `STEPFUN_API_KEY` + optional `STEPFUN_PROXY_URL` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| OpenAI-compatible | `OPENAICOMPATIBLE_API_KEY` + `OPENAICOMPATIBLE_PROXY_URL` |
| Anthropic-compatible | `ANTHROPICCOMPATIBLE_API_KEY` + `ANTHROPICCOMPATIBLE_PROXY_URL` + optional `ANTHROPICCOMPATIBLE_AUTH_MODE` |
| Ollama | auto-discovered (`ENABLED_OLLAMA=0` to disable) |

Complete map (Azure, Bedrock, OpenRouter, Zhipu, and 40+ others): [`src/envs/llm.ts`](src/envs/llm.ts) · [Model Providers](https://github.com/lqdflying/chathub/wiki/Model-Providers)

Account JSON backup (not object storage) is **Settings → Storage**. [Backup and Restore](https://github.com/lqdflying/chathub/wiki/Data-Backup-and-Restore)

---

## Development

```bash
pnpm install
bun run dev         # Next.js dev server on :3010
bun run type-check
bun run lint
bun run db:generate
bun run db:migrate  # requires DATABASE_URL
bun run db:studio
```

Repo layout: [Architecture Overview](https://github.com/lqdflying/chathub/wiki/Architecture-Overview).

---

## Docker Release

GitHub Actions builds `docker.io/lqdflying/chathub` on version tags. GA `v*.*.*` updates `:latest`. Canaries (`v*.*.*-canary.*`) do not. The current GA is **v2.1.5**. The next canary is `v2.1.6-canary.N`. [Release Workflow](https://github.com/lqdflying/chathub/wiki/Release-Workflow)

---

## License

Based on [LobeChat](https://github.com/lobehub/lobe-chat) — [Apache 2.0](./LICENSE).
