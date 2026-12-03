# The AI SDK persistence example, minus the database

Vercel's [Next.js chat example](https://github.com/vercel/ai/tree/main/examples/next) (message
persistence, server-side rendering and resumable streams), with [Twigg](https://twigg.ai) in place
of its chat store and Redis. Same UI, same `useChat`. The app keeps nothing: Twigg stores every
message, assembles the context for the model, and knows which turn is still running.

Deploy your own (it asks for a `TWIGG_API_KEY`, nothing else):

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FTwigg-AI-Ltd%2Ftwigg-ai-sdk&root-directory=examples%2Fno-database&project-name=twigg-chat&repository-name=twigg-chat&env=TWIGG_API_KEY&envDescription=Your%20Twigg%20API%20key&envLink=https%3A%2F%2Ftwigg.ai)

Or run it locally:

```bash
cp .env.example .env.local   # add your TWIGG_API_KEY
pnpm install
pnpm dev
```

Open http://localhost:3000, send a few messages, reload the page, open the chat list.

## What changed

The line-by-line diffs, file by file, are in [COMPARISON.md](COMPARISON.md).

| Upstream | Here |
| --- | --- |
| `util/chat-store.ts`: `createChat`, `readChat`, `saveChat`, `appendMessageToChat`, JSON files in `.chats/` | deleted. `util/twigg.ts` makes the Twigg client and the visitor's namespace |
| route: load the chat, splice it for regenerate and edit, save the user message, `saveChat` in `onFinish` | `readChatRequest` works out the turn (new message, regenerate, edit); Twigg stores it as it runs |
| client sends the last message (or, for regenerate, nothing) with a hand-written `prepareSendMessagesRequest` | `prepareSendMessagesRequest: twiggRequest` |
| resumable streams through Redis (`resumable-stream`), the stream id kept in the chat file | `resumeUIMessageStream`: Twigg knows which run is live, so there is nothing to store. The answer arrives whole once the turn finishes, instead of token by token |
| Stop writes `canceledAt` to the chat file; the route polls it once a second | `stopChat`: Twigg stops the turn |
| page: `readChat` and `readAllChats` | `loadUIMessages` and `listChats` |
| no access control: anyone can open any chat id | each visitor has a namespace (`proxy.ts` sets a cookie), so a guessed chat URL loads empty |
| dependencies: `resumable-stream`, `throttleit`, Redis, an AI Gateway key | `@twigg/ai-sdk`, `@twigg/sdk`, a Twigg key |

## Differences to know

- **Regenerate and "Replace with Hello" show on the latest message only.** Twigg rewinds the latest
  turn; upstream could rewind to any message.
- **A resumed answer arrives whole**, when the turn finishes, rather than streaming.
- **A message sent while a turn is still running waits for it** (up to 30 seconds) instead of
  running alongside it.
- The model is `gpt-6-luna` through Twigg; any [Twigg model](https://twigg.ai/models) works, and can
  change from one message to the next.

Ported from [vercel/ai](https://github.com/vercel/ai) `examples/next` (Apache-2.0).
