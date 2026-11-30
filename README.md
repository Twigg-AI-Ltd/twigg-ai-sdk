# Twigg for the Vercel AI SDK

- [`packages/ai-sdk`](packages/ai-sdk): `@twigg/ai-sdk`, the provider and `loadChat`.
- [`examples/next-chat`](examples/next-chat): a Next.js chat app with `useChat`, tools, image
  uploads, model switching and a chat list, with no database.
- [`examples/next-chat-sdk`](examples/next-chat-sdk): the same app on `@twigg/sdk` alone, for
  comparison.
- [`examples/node`](examples/node): scripts for `generateText`/`streamText`/structured output, a
  `ToolLoopAgent` with tool approval and a model switch, a background job, and regenerate/edit.
- [`docs`](docs): launch drafts (AI SDK community provider page, forum post), the launch checklist
  and the comparison with Vercel's chatbot template.

```bash
pnpm install
pnpm build
pnpm check                       # typecheck and tests
cp .env.example .env             # add TWIGG_API_KEY
pnpm --filter @twigg/ai-sdk live # live check against the API
pnpm --filter twigg-next-chat dev
pnpm --filter twigg-node-examples agent   # or basics, background-job, rewind
```

`basics` (structured output) and `rewind` need Twigg API 0.1.7.
