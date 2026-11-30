# Twigg for the Vercel AI SDK

- [`packages/ai-sdk`](packages/ai-sdk): `@twigg/ai-sdk`, the provider and `loadChat`.
- [`examples/next-chat`](examples/next-chat): a Next.js chat app with `useChat`, tools, image
  uploads, model switching and a chat list, with no database.
- [`docs`](docs): launch drafts (AI SDK community provider page, forum post).

```bash
pnpm install
pnpm build
pnpm check                       # typecheck and tests
cp .env.example .env             # add TWIGG_API_KEY
pnpm --filter @twigg/ai-sdk live # live check against the API
pnpm --filter twigg-next-chat dev
```
