# Twigg for the Vercel AI SDK

`useChat` with no database: [Twigg](https://twigg.ai) stores the conversation, runs the model and
records the cost, and the AI SDK renders it.

- [`packages/ai-sdk`](packages/ai-sdk): `@twigg/ai-sdk`. The native route for chat apps
  (`readChatRequest`, `toUIMessageStreamResponse`, `loadUIMessages`, `twiggRequest`), and the
  provider for AI SDK Core and agents (`@twigg/ai-sdk/provider`).
- [`examples/no-database`](examples/no-database): Vercel's Next.js persistence example, ported to
  Twigg with its chat store and Redis deleted. The headline demo.
- [`examples/agent`](examples/agent): a `ToolLoopAgent` background job on the provider, with a tool
  approval, a model switch mid-run and the run read back afterwards.
- [`docs`](docs): launch drafts (AI SDK community provider page, memory page entry, forum post),
  the launch checklist, the native-route design and the comparison notes.

```bash
pnpm install
pnpm build
pnpm check                          # typecheck and tests
cp .env.example .env                # add TWIGG_API_KEY
pnpm --filter @twigg/ai-sdk live    # live check of both routes against the API
pnpm --filter twigg-no-database dev # the demo (copy .env.example to .env.local there first)
pnpm --filter twigg-agent-example start
```
