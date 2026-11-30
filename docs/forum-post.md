# Vercel Community forum post (draft)

Category: **AI SDK** (Showcase, if that tag exists). Copy is a draft for Matti to revise.

---

**Title:** useChat without a chat store: a Twigg provider for the AI SDK

Hi all. We've published `@twigg/ai-sdk`, a provider that moves the conversation behind `useChat`
off your database and onto Twigg.

**The problem.** The [persistence guide](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence)
leaves storage to you, which is the right call for a toolkit. In practice that means a messages
table, `createChat` / `loadChat` / `saveChat`, server-side message ids, validation of stored tool
parts, and later, trimming when a long chat no longer fits the context window. If you want
to switch models halfway through a chat, you also own converting the history between providers.

**What the provider does.** Twigg stores the conversation, including tool calls and their
results, and assembles the context for whichever model answers each turn:

```ts
const result = streamText({
  model: twigg("claude-sonnet-5-5", { externalId: id }), // useChat's id; created on first use
  messages: await convertToModelMessages([message]),
  tools,
});
```

And on page load:

```ts
const messages = await loadChat({ externalId: id }); // UIMessage[] for useChat
```

That's the whole store: no `saveChat`, no schema, no `onEnd` write. Switching to `gpt-6-luna` or
`gemini-3.1-flash-lite` on the next message keeps the full conversation, and each step's
`providerMetadata.twigg.cost` tells you what the turn cost.

**Example app.** A Next.js chat with tools, image uploads, a model switcher and a chat list,
with no database: [link to repo / deployed demo].

**What it doesn't do yet.** `regenerate()` adds a new turn instead of replacing the last answer;
sampling settings like `temperature` are ignored with a warning; `loadChat` returns text, not
images, for past messages.

It's on npm as `@twigg/ai-sdk` and works with AI SDK 7 (`streamText`, `generateText`,
`ToolLoopAgent`, `useChat`). Feedback welcome, especially from anyone who has built chat
persistence themselves: what did we miss?

---

## Short version (X / LinkedIn / Bluesky)

useChat keeps your chat in React state, and the persistence guide leaves the database to you.
`@twigg/ai-sdk` stores the conversation on Twigg instead: no messages table, any model per
turn, cost per turn. Next.js example with tools and a model switcher: [link]

## Where to post

1. Vercel Community, AI SDK category (this post).
2. GitHub `vercel/ai` Discussions, Show and tell: same text, shorter intro.
3. dev.to: a longer "before and after" walkthrough using the diff from the package README.
4. r/nextjs: lead with the example app, not the package.
