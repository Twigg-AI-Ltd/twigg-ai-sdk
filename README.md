# twigg-ai-sdk (prototype)

A Twigg provider for the Vercel AI SDK (v7, LanguageModelV4). Twigg holds the conversation, so
the app sends only the new message: no messages table, no history replay, any model per turn.

```ts
import { streamText } from "ai";
import { twigg, loadChat } from "./src/index.js";

// Server route: useChat's chat id is the Twigg external id. The chat is made on first use.
const result = streamText({ model: twigg("claude-sonnet-5", { externalId: id }), messages, tools });

// Page load: the chat back as UIMessages for useChat({ messages }).
const initial = await loadChat({ externalId: id });
```

Only the part of the prompt after the last assistant message is sent (the new user turn, or tool
results inside a tool loop), so it works whether the client sends the whole history or just the
last message.

- `npx tsx test/offline.ts`: streamText over recorded production streams, no network.
- `npx tsx --env-file=.env examples/live.ts`: memory across models, a tool loop, loadChat.

Not done yet: file/image parts, regenerate (re-sends the prompt as a new turn), tool approvals,
structured output (`responseFormat`), sampling settings (Twigg API has none; reported as warnings).
