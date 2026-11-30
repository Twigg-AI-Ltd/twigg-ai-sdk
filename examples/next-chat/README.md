# Next.js chat on Twigg

A `useChat` app with tools, image uploads, model switching and a chat list. There is no database:
conversations, the chat list and per-turn costs all come from [Twigg](https://twigg.ai) through
[`@twigg/ai-sdk`](../../packages/ai-sdk).

```bash
echo "TWIGG_API_KEY=..." > .env.local
pnpm dev
```

Open http://localhost:3000, ask "Is it warmer in Oslo or Rome?", switch the model and ask a
follow-up, then reload the page.

| File | What it does |
| --- | --- |
| `app/api/chat/route.ts` | `streamText` with the Twigg model; adds the model and cost to each answer |
| `app/chat/[id]/page.tsx` | `loadChat` on page load |
| `app/chat/[id]/chat.tsx` | `useChat`, sending only the new message |
| `app/layout.tsx` | the sidebar, listing the namespace's chats from Twigg |
| `lib/server.ts` | the namespace and a demo `weather` tool |

This demo has no sign-in, so anyone with a chat's URL can read it. In a real app, put the
user's id in the namespace or the external id, such as `${userId}:${chatId}`.
