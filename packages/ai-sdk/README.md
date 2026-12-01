# @twigg/ai-sdk

**`useChat` with no database.** [Twigg](https://twigg.ai) stores every message, runs the model
(any model, switchable per message), assembles and compacts the context, and records the cost of
each turn. Your app sends the new message and renders the stream: the AI SDK's persistence guide,
minus the database.

| AI SDK persistence guide | With Twigg |
| --- | --- |
| `createChat()`: insert a row, return an id | nothing: the chat is created by its first message |
| `loadChat(id)`: read rows into `UIMessage[]` | `loadUIMessages(twigg, id)` |
| `saveChat()` in `onFinish` | nothing: Twigg stores the turn as it runs |
| send every message, trim them to fit the window | send the new message; Twigg assembles the context |
| resumable streams on Redis | `resumeUIMessageStream`: Twigg knows which turn is running |

```bash
npm install @twigg/ai-sdk @twigg/sdk ai @ai-sdk/react
```

## Which part to use

- **A chat UI** (`useChat`, AI Elements, assistant-ui): the native route, `@twigg/ai-sdk`. Your
  route runs the turn on Twigg and streams it in the AI SDK's UI protocol. Recommended.
- **AI SDK Core code and agents** (`generateText`, `streamText`, `ToolLoopAgent`, background
  jobs): the provider, `@twigg/ai-sdk/provider`. A drop-in model that remembers.

## Quickstart

```ts
// app/api/chat/route.ts
import { namespace, readChatRequest, toUIMessageStreamResponse } from "@twigg/ai-sdk";
import { Twigg } from "@twigg/sdk";
import { after } from "next/server";

const twigg = new Twigg(); // TWIGG_API_KEY

export async function POST(req: Request) {
  const user = await getSignedInUser(); // your auth
  const chat = await readChatRequest(req, twigg, {
    namespace: namespace("users", user.id), // this user's chats, and only theirs
    tools: [weather],                       // @twigg/sdk tool()s
  });
  const run = twigg.responses.runToolsByExternalId(chat.id, {
    ...chat.request,
    model: "claude-sonnet-5-5",
    system: "You are a helpful assistant.",
  });
  return toUIMessageStreamResponse(run, { chat, waitUntil: after });
}
```

```tsx
// app/chat/[id]/page.tsx: the chat as useChat wants it, from Twigg
const messages = await loadUIMessages(twigg, id, { namespace: namespace("users", user.id), tools });
return <Chat id={id} initialMessages={messages} />;

// app/chat/[id]/chat.tsx: plain useChat, sending only the new message
const { messages, sendMessage } = useChat({
  id,
  messages: initialMessages,
  transport: new DefaultChatTransport({ api: "/api/chat", prepareSendMessagesRequest: twiggRequest }),
  sendAutomaticallyWhen: twiggSendAutomaticallyWhen, // continue after approvals and client tools
});
```

That is the whole integration. [`examples/no-database`](../../examples/no-database) is Vercel's
own persistence example ported this way, with its chat store and Redis deleted.

## The native route

### `twiggRequest` (client)

A `prepareSendMessagesRequest` that sends the chat id, the latest message, and useChat's `trigger`
and `messageId`. Twigg has the rest. It imports nothing, so it adds nothing to the client bundle.

### `readChatRequest(req, twigg, { namespace, tools })` (server)

Works out the turn the request asks for and returns `{ id, request, replyId, kind, message, tools }`.
Spread `request` into `runToolsByExternalId` (it carries the input, your `tools` and the
namespace); pass the whole result to the stream as `{ chat }`.

- **`namespace` is required**: the user's own, such as `namespace("users", user.id)`. A chat id
  from another namespace is answered 404 before anything else is read, as if it did not exist,
  and new chats are created in it. The browser chooses chat ids, so this is what keeps users
  apart.
- **`tools`** are the turn's tools. Besides going into `request`, they decide what a browser may
  answer: outputs only for client-side tools (no `run`), approvals only for tools that run here.

- **A new message** becomes a prompt with its attachments (useChat's data URLs, inline), stored
  with the message's id so a reload returns the same id. A repeated request is idempotent.
- **`regenerate()`** answers the last message again; **`sendMessage({ text, messageId })`** on the
  last message edits it. Both reach the latest turn only: an older message is refused with 409.
  A retry (`regenerate()`) of a message that never reached Twigg, after a failed send, sends it.
- **Tool answers** continue the turn: approval responses for pending calls of tools that run
  here, outputs for pending calls of client-side tools, named after the stored call. Anything
  else in the message is ignored: a browser cannot invent calls, answer for a server tool, or
  rewrite what is stored.
- **A turn still running** (a reload cut it off, a double submit) is waited for, up to
  `waitForRunning` (30 s), so the new message follows it instead of failing.

A request to refuse throws `ChatRequestError`, with `status` and `toResponse()`:

```ts
try {
  chat = await readChatRequest(req, twigg, { namespace, tools });
} catch (error) {
  if (error instanceof ChatRequestError) return error.toResponse();
  throw error;
}
```

### `toUIMessageStreamResponse(run, options)` (server)

Streams a tool loop (`runToolsByExternalId`) or a single turn (`responses.createByExternalId`) as
useChat's UI message stream: text, reasoning, tool input and output, approval requests, a step per
turn, compaction status, errors that say what to do next. Options:

- `chat`: what `readChatRequest` returned. The answer streams into its `replyId`, and calls of
  tools that run here are marked `providerExecuted`, so the browser waits only for its own.
- `messageMetadata(summary)`: metadata on finish. Default `{ model, cost, costCurrency }`.
- `waitUntil`: `after` on Next.js. The turn finishes, and is stored, even if the browser leaves.
- `onError(error)`: the text shown for an error.

`toUIMessageStream` returns the chunks instead, for `createUIMessageStream` and friends.

### `loadUIMessages(twigg, id, options?)` (server)

The chat as `UIMessage[]` for `useChat({ messages })`; `[]` for a chat that does not exist yet.
Prompts keep the ids they were sent with, answers are `replyId(promptId)` as they streamed, tool
calls are merged with their results (or shown as denied), and images come back as data URLs.

- `namespace`: return `[]` unless the chat is in this namespace. **Always pass it when the id comes
  from a URL**, so one user cannot read another's chat by guessing its id.
- `tools`: the route's tools. Calls the server ran show as it streamed them, and a call still
  waiting for approval comes back as an approval request, so its buttons survive a reload.
- `messageMetadata({ role, createdAt })`: rebuild metadata, such as a timestamp, from history.
- `media: "none"`: leave attachments out.

### Stopping and resuming

A turn is not tied to the request that started it: closing the tab, reloading or losing the
connection leaves it running, and its answer is stored. So:

- **Stop** is a request of its own: `stopChat(twigg, id, { namespace })`, from a
  `DELETE /api/chat/[id]/stream` route that the Stop button calls. useChat's own `stop()` only
  closes the browser's connection: the turn would carry on, and be billed, to the end.
- **Resume** after a reload: on the page, check `isChatRunning(twigg, id, { namespace })` *before*
  loading the messages, pass it to useChat as `resume`, and drop the running turn's partial
  answer (`dropRunningAnswer(messages)`). Answer useChat's `GET /api/chat/[id]/stream` with
  `resumeUIMessageStream(twigg, id, { namespace, tools })`: it follows the turn through its tool
  loop and streams the answer whole when done, sending keep-alives meanwhile. Its `timeout`
  (default 240 s) should sit under the route's `maxDuration`.

### Tools and approvals

Tools are `@twigg/sdk` tools (Zod or JSON Schema), run by the tool loop in your route:

```ts
const deleteFile = tool({
  name: "delete_file",
  input: z.object({ path: z.string() }),
  needsApproval: true, // or a function of the input
  run: ({ path }) => fs.rm(path),
});
```

- A tool with `needsApproval` pauses the turn (the whole step, other calls included): useChat
  gets an approval request, and `addToolApprovalResponse` answers it. The approved call runs with
  the arguments the model sent; a denial goes back to the model with its reason.
- A tool without `run` is answered in the browser: useChat's `onToolCall` and `addToolOutput`.
- Use `sendAutomaticallyWhen: twiggSendAutomaticallyWhen` for both. It continues once every call
  waiting on the browser is answered, including steps that mix them with server tools, which the
  AI SDK's own `lastAssistantMessageIsComplete...` helpers wait on forever.
- In the UI, tool parts are `tool-<name>`, as with `streamText`.

### Users and chat lists

`namespace("users", user.id)` builds a namespace, one segment per part. Ids that are not already
valid segments are escaped, never merged, so two users never share a namespace, and an empty
id throws. Chats are created in the namespace `readChatRequest` was given; an id already used in
another namespace is refused.
`listChats(twigg, { namespace, limit })` lists them, newest first, for a sidebar.

### Moving an existing app

`importUIMessages(twigg, id, messages)` stores a conversation from your own database as a chat's
history. It only writes to an empty chat, so calling it before the first Twigg turn of every
migrated chat is safe. Imported messages get new ids, and reasoning and files are not imported.

### Compaction

When a chat outgrows the model's window, Twigg summarises older messages before the turn runs.
The stream sends a transient `data-twigg-compacting` part meanwhile; show it with useChat's
`onData`.

## The provider: `@twigg/ai-sdk/provider`

For AI SDK Core and agents: a model bound to a Twigg chat, so each call sends only what is new.

```ts
import { twigg } from "@twigg/ai-sdk/provider";

const { text } = await generateText({
  model: twigg("claude-haiku-5-5", { chatId: "job-42" }), // your id; created on first use
  prompt: "Summarise yesterday's sales.",
});
// Later, on any model, with no history sent:
await generateText({ model: twigg("gpt-6-luna", { chatId: "job-42" }), prompt: "And the trend?" });
```

- **The chat:** `chatId` (your id) on the model, or `providerOptions: { twigg: { chatId } }` per
  call. `chat: { namespace, title }` describes it on creation. `twiggChatId` takes Twigg's own id.
- **What is sent:** everything after the last assistant message (the new prompt, or tool results
  inside a loop), plus the system prompt. Earlier messages in the prompt are not sent: Twigg
  already has the chat's history. To bring in history Twigg does not have, use `importUIMessages`.
- **Tools and agents:** `streamText` tools, multi-step loops, `ToolLoopAgent` and tool approvals
  work as with any provider. See [`examples/agent`](../../examples/agent).
- **`messageId`** makes a call idempotent (a repeat returns the first answer) and is stored with
  the prompt. **`trigger: "regenerate" | "edit"`** rewinds the latest turn first.
- **Structured output** (`Output.object()` and friends) uses each model's native structured
  outputs; a model without them answers in text with a warning. **`toolChoice`** is passed
  through; Claude models cannot be forced and warn. **`reasoning`** maps to Twigg's reasoning
  effort (`reasoningEffort` overrides it).
- **Cost** per step is in `providerMetadata.twigg.cost`, with `runId`, `chatId` and notices.
- **Errors** are `APICallError`s whose message says what to do next. Rate limits, a busy chat
  and server errors are retried by the Twigg client (honouring Retry-After), not twice.
- **Attachments** are checked against the model's limits before sending; one that does not fit
  fails with a 413 naming the file and the limit.
- Models are Twigg catalogue names (`twigg.models()`); gateway ids such as
  `anthropic/claude-sonnet-5.5` are matched to them. Models serialize across workflow steps
  without the API key.

## Limitations

- **Regenerate and edit reach the latest turn only.** Offer them on the last message.
- **A resumed answer arrives whole** when its turn finishes, not token by token.
- **Metadata from streaming is not stored.** Rebuild it on load with `messageMetadata`; model and
  cost per message after a reload are not available yet.
- **The provider sends only what follows the last assistant message.** Twigg's stored history,
  not the prompt array, is the conversation, so earlier messages in the prompt are not sent and
  `setMessages` on the client does not change what is stored.
- **Sampling settings** (`temperature`, `topP`, `seed`, `stopSequences`, penalties) are not part
  of the Twigg API; the provider warns and ignores them.
- **One-off calls** with no conversation (titles, classification) fit any other provider better.

## License

MIT
