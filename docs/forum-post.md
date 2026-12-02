# Vercel Community forum post (draft)

Category: **AI SDK** (Showcase, if that tag exists). Copy is a draft for Matti to revise.

---

**Title:** useChat with no database: Twigg for the AI SDK

Hi all. We've published `@twigg/ai-sdk`, which moves the conversation behind `useChat` off your
database and onto Twigg.

**The problem.** The [persistence guide](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence)
leaves storage to you, which is the right call for a toolkit. In practice that means a messages
table, `createChat` / `loadChat` / `saveChat`, server-side message ids, Redis for resumable
streams, and later, trimming when a long chat no longer fits the context window. Switching models
halfway through a chat means converting the history between providers too.

**What it does.** Twigg stores the conversation (tool calls and results included), runs the
model, assembles and compacts the context, and records each turn's cost. Your route:

```ts
const chat = await readChatRequest(req, twigg); // the new message, a regenerate or an edit
const run = twigg.responses.runToolsByExternalId(chat.id, { ...chat.request, model, tools });
return toUIMessageStreamResponse(run, { messageId: chat.replyId });
```

On page load, `loadUIMessages(twigg, id)` returns the chat as `UIMessage[]`. On the client,
`prepareSendMessagesRequest: twiggRequest` sends only the new message. No `saveChat`, no schema,
no Redis: a reload mid-answer resumes from Twigg, and the next message can go to a different
model with the whole conversation intact.

**The demo** is the AI SDK's own Next.js persistence example, with its chat store and Redis
deleted: [link to repo / deployed demo]. For AI SDK Core and agents there is also a provider
(`@twigg/ai-sdk/provider`), so `generateText` and `ToolLoopAgent` keep their memory on Twigg.

**What it doesn't do yet.** Regenerate and edit reach the latest message only; a resumed answer
arrives whole rather than streaming; sampling settings like `temperature` are ignored with a
warning.

It's on npm as `@twigg/ai-sdk` and works with AI SDK 7. Feedback welcome, especially from anyone
who has built chat persistence themselves: what did we miss?

---

## Short version (X / LinkedIn / Bluesky)

useChat keeps your chat in React state, and the persistence guide leaves the database to you.
`@twigg/ai-sdk` stores it on Twigg instead: no messages table, no Redis, any model per turn,
cost per turn. Vercel's own persistence example, minus the database: [link]

## Where to post

1. Vercel Community, AI SDK category (this post).
2. GitHub `vercel/ai` Discussions, Show and tell: same text, shorter intro.
3. dev.to: a longer "before and after" walkthrough using the diff from the package README.
4. r/nextjs: lead with the example app, not the package.
