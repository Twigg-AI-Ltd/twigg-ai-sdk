# Launch checklist

Nothing here has been published. Each step is outward-facing and Matti's call.

## 1. Repo and package

- [ ] Create a public GitHub repo (suggested `Twigg-AI-Ltd/twigg-ai-sdk`) and push.
- [ ] Add CI: `pnpm install && pnpm build && pnpm check` on PRs.
- [ ] Publish `@twigg/sdk` 0.5.0 first, then remove the `overrides` block from
      `pnpm-workspace.yaml` (it copies `@twigg/sdk` from the local checkout; rerun
      `pnpm install` after SDK changes until then) and reinstall.
- [ ] Deploy Twigg API 0.1.7, then run the live checks for regenerate, edit, `toolChoice` and
      structured output (offline tests only so far).
- [ ] `npm publish --access public` from `packages/ai-sdk` (the `@twigg` scope already exists,
      `@twigg/sdk` is published there). Check `pnpm pack` contents first: `dist`, README, LICENSE.
- [ ] Decide the version policy alongside `@twigg/sdk` (it pins `@twigg/sdk@^0.5.0`, which
      needs Twigg API 0.1.7+).

## 2. Demo

- [ ] Deploy `examples/next-chat` to Vercel with `TWIGG_API_KEY` set. For a public demo, add
      rate limiting (Vercel BotID or a simple per-IP cap) and a spend cap on the key, and
      consider restricting the model list to cheap models.
- [ ] Record a 30-second clip: ask a tool question, switch model, ask a follow-up, reload.

## 3. Docs listings (PRs to vercel/ai)

- [ ] Community provider page: `docs/vercel-ai-pr/twigg.mdx` goes to
      `content/providers/03-community-providers/`. Check the folder for the numbering prefix
      and an existing page's frontmatter before opening the PR.
- [ ] Memory page entry: `docs/vercel-ai-pr/memory-section.mdx`, under "Memory Providers" in
      `content/docs/03-agents/06-memory.mdx`. Separate PR; it is the higher-traffic listing.
- [ ] Both need the npm package to be live first.

## 4. Posts

See `docs/forum-post.md`. Post after the package, repo and demo are live, and link all three.

## 5. Twigg side

- [ ] Add the provider to twigg.ai/docs (an "AI SDK" page under integrations) and the
      ecosystem section on the landing page.
- [ ] Tag requests from the provider (for example a `User-Agent` suffix or `client_data`) so
      adoption shows up in the growth dashboard.
