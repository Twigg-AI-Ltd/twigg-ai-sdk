# Launch checklist

Nothing here has been published. Each step is outward-facing and Matti's call.

## 1. Repo and package

- [x] Create the GitHub repo `Twigg-AI-Ltd/twigg-ai-sdk` (private for now) and push.
- [ ] Make the repo public at launch.
- [ ] Add CI: `pnpm install && pnpm build && pnpm check` on PRs.
- [x] Publish `@twigg/sdk` 0.5.0 first, then remove the `overrides` block from
      `pnpm-workspace.yaml` and reinstall. (Done 2026-12-01: the workspace now installs
      0.5.0 from npm.)
- [ ] Publish `@twigg/sdk` 0.6.0 (approvals, client-side tools, `pendingToolCalls`,
      `media.fromDataUrl`; live-tested 2026-12-01), then remove the `overrides` block from
      `pnpm-workspace.yaml` again and reinstall.
- [x] Twigg API 0.1.7 is live: regenerate, edit and the tool loop pass `pnpm live`.
- [ ] `npm publish --access public` from `packages/ai-sdk` (the `@twigg` scope already exists).
      Check `pnpm pack` contents first: `dist`, README, LICENSE, llms.txt.
- [ ] Decide the version policy alongside `@twigg/sdk` (a peer dependency, `^0.6.0`).

## 2. Demo

- [ ] Deploy `examples/no-database` to Vercel with `TWIGG_API_KEY` set, and add a deploy button
      to its README. For a public demo, add rate limiting (Vercel BotID or a per-IP cap) and a
      spend cap on the key.
- [ ] Later, in its own repo: `twigg-chatbot`, a fork of `vercel/chatbot` with a deploy button.
- [ ] Record a 30-second clip: send, reload mid-answer, regenerate, open the chat list.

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
