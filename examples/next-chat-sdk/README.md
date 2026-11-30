# Next.js chat on @twigg/sdk (no AI SDK)

The same app as [`next-chat`](../next-chat), built with only [`@twigg/sdk`](https://www.npmjs.com/package/@twigg/sdk):
no `ai`, no `useChat`. Tools, image uploads, model switching, a chat list and cost per answer,
with no database.

```bash
echo "TWIGG_API_KEY=..." > .env.local
pnpm dev
```

The route runs the tool loop with `runToolsByExternalId` and streams newline-delimited JSON
(`lib/messages.ts` defines the lines). The browser keeps its own message state and applies each
line with `applyLine`. `lib/server.ts` maps chat history back to messages on reload.
