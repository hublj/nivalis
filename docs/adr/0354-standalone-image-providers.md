# ADR 0354: Standalone image providers behind GenerateImages

- Supersedes: none
- Relates to: ADR 0353, `docs/spec/03-runtime/21-image-generation.md`

## Context

The main conversation already calls image generation through the
`GenerateImages` tool, but the binding (`settings.imageGeneration`) can only
point at a chat provider row that happens to expose an image model. That path
was built around OpenAI Images plus the OpenRouter and Codex exceptions: the
catalog check rejects image models published under other vendor APIs, OAuth
rows outside Codex are refused, and a new image vendor has to be registered as
a chat provider first. Adding a domestic-only image service such as SenseNova
therefore fails even when its endpoint is OpenAI-Images compatible, and a
provider whose wire format differs has no place to plug in.

## Decision

1. **A standalone provider list.** `AppSettings.imageProviders` stores
   self-contained rows `{ id, name, presetKey?, protocol, baseUrl, models[] }`.
   Host-core validates the shape (at most 32 providers, 64 models each, known
   protocol ids, bounded strings) and keeps the field in the portable
   application settings domain. `imageGeneration` / `imageGenerationModels`
   may reference either a chat provider row or an `imageProviders` id;
   pruning and config-sync reference checks accept both, and removing a
   standalone provider drops bindings to it on the next settings read/write.
2. **Own credential per provider.** The API key is stored in the host
   SecretStore under `image-provider:<id>`, never in settings. The renderer
   writes, clears and probes existence only through
   `imageProviders.setSecret` / `imageProviders.secretStatus`; the runtime
   reads the key in Electron main. Image provider secrets are not part of
   config sync in this decision.
3. **Protocol as a pluggable adapter choice.** `protocol` selects the request
   transport in the agent-runtime adapter:
   - `openai-images` — existing OpenAI Images behaviour (JSON generation,
     multipart edits);
   - `openai-images-json` — JSON on both routes, edits send
     `images: [{ image_url: data… }]` (SenseNova);
   - `siliconflow-images` — one generation route, `image_size`, reference
     images as `images: [{ url: data… }]`, responses accepted from
     `data[]` or `images[]`.
   Adding another wire family is another adapter mapping, not a new settings
   shape.
4. **Presets fill the form; Custom covers the rest.** Shared exposes
   `IMAGE_PROVIDER_PRESETS` for SenseNova, Zhipu BigModel, Volcengine Ark and
   SiliconFlow. A preset only prefills name, base URL, protocol and suggested
   model ids; the saved row is an ordinary standalone provider. Custom lets
   the user choose the protocol explicitly.
5. **Model discovery.** `imageProviders.fetchModels` calls
   `GET {baseUrl}/models` with the typed key or the saved provider secret,
   accepts `{data:[{id}]}` or `{models:[…]}`, bounds the response and returns
   a structured error code. A failed fetch never blocks manual model entry.
6. **Resolution order.** The image service resolves a binding against
   `imageProviders` first; when no row matches, the legacy chat-provider path
   runs unchanged. The picker, availability checks and default planning
   accept the standalone rows too, so a standalone default survives unrelated
   chat-provider saves.
7. **No per-vendor parameter schema; free-form params and error feedback.**
   Settings configures only provider, protocol, base URL, key and models.
   `GenerateImages` accepts an optional free-form JSON `params` object (top
   level and/or per item, item keys win, ≤ 16 KB) that the runtime forwards
   after adapter defaults and before runtime-owned fields (`model`, `prompt`,
   reference images). Presets and custom providers behave identically: the
   agent fills `watermark`, `size`, `seed`, `steps` and any other vendor fields
   from the provider's own docs, with no whitelist to maintain per vendor.
   Failed items return the provider's bounded, credential-redacted error text
   (`errorMessage`, ≤ 2,000 characters) so the agent can correct params itself
   instead of requiring a new settings control for every vendor error.

## Consequences

- Any synchronous OpenAI-Images-style image service can be added from
  Settings without touching the chat provider list; providers with a
  different wire format need one adapter entry.
- The legacy "mark a chat model as image model" flow keeps working and its
  stored data needs no migration.
- Config sync carries the non-secret provider rows but not their keys; a
  synced device must enter the key once.
- `settings.imageProviders` is validated in host-core as the authoritative
  boundary; renderer-side parsing is tolerant and never writes malformed
  rows.
- New providers need no parameter form: the agent reads the provider's docs or
  its returned parameter error and supplies `params` per request. Provider
  error bodies are now visible (bounded and redacted) in failed image results,
  superseding the earlier rule that image tool results never disclose upstream
  response bodies.

## Alternatives rejected

- **Reuse chat provider rows with a flag.** Keeps one credential store and
  one model catalog, but drags image-only vendors through chat-provider
  validation and the catalog API allowlist that caused the original failure,
  and makes "model list" mean two different things.
- **A new host-core table and CRUD RPC surface.** Cleaner ownership, but
  requires a schema migration plus a larger RPC surface for fields that are
  already app settings; the settings snapshot already supports atomic
  writes, pruning and config sync portability.