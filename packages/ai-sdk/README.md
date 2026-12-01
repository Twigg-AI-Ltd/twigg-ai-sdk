# @twigg/ai-sdk

The [Twigg](https://twigg.ai) provider for the [Vercel AI SDK](https://ai-sdk.dev).

Twigg is the AI backend behind your `useChat`: it stores every conversation, assembles and
compacts the context for whichever model answers each turn, and records what every turn cost.
Your app keeps its AI SDK code and drops the chat store.

- **Storage.** Messages, tool calls and tool results live on Twigg. No messages table, no
  `saveChat`, no `onFinish` writes.
- **Context.** Twigg assembles each turn's context from the stored chat, compacting long
  chats to fit the model's window and applying your namespace's retention settings, so there is
  no hand-written slicing.
- **Any model, any turn.** Claude, GPT, Gemini, Grok and open-weight models through one key.
  Switch models mid-conversation and the history comes along.
- **Visibility.** Cost and token usage per turn, per chat and per namespace.

```bash
npm install @twigg/ai-sdk ai
```

Set `TWIGG_API_KEY` in your environment. Keys are at [twigg.ai](https://twigg.ai).

Regenerate and edit, `toolChoice` and structured output need Twigg API 0.1.7 or later (through
`@twigg/sdk` 0.5).

## Server route

```ts
// app/api/chat/route.ts
import { twigg } from "@twigg/ai-sdk";
import { convertToModelMessages, createUIMessageStreamResponse, streamText, toUIMessageStream } from "ai";

export async function POST(req: Request) {
  const { id, message } = await req.json();

  const result = streamText({
    // useChat's chat id is the Twigg chat's external id. The chat is created on first use.
    model: twigg("claude-sonnet-5-5", { externalId: id }),
    messages: await convertToModelMessages([message]),
    tools,
  });

  return createUIMessageStreamResponse({ stream: toUIMessageStream({ stream: result.stream }) });
}
```

## Page load

```ts
// app/chat/[id]/page.tsx
import { loadChat } from "@twigg/ai-sdk";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const messages = await loadChat({ externalId: id }); // UIMessage[], [] for a new chat
  return <Chat id={id} initialMessages={messages} />;
}
```

## Client

Standard `useChat`. Since the history is on Twigg, the transport only needs the new message:

```tsx
const { messages, sendMessage } = useChat({
  id,
  messages: initialMessages,
  transport: new DefaultChatTransport({
    api: "/api/chat",
    prepareSendMessagesRequest: ({ id, messages }) => ({ body: { id, message: messages.at(-1) } }),
  }),
});
```

Sending the whole `messages` array also works: the provider sends Twigg only what came after the
model's last turn.

## Compared with the AI SDK persistence guide

The [message persistence guide](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence)
has you build a chat store. With Twigg it goes away:

```diff
  export async function POST(req: Request) {
    const { message, id } = await req.json();
-   const previousMessages = await loadChat(id);
-   const messages = [...previousMessages, message];
-   const validatedMessages = await validateUIMessages({ messages, tools });

    const result = streamText({
-     model: "anthropic/claude-sonnet-5-5",
-     messages: await convertToModelMessages(validatedMessages),
+     model: twigg("claude-sonnet-5-5", { externalId: id }),
+     messages: await convertToModelMessages([message]),
      tools,
    });

    return createUIMessageStreamResponse({
      stream: toUIMessageStream({
        stream: result.stream,
-       originalMessages: messages,
-       onEnd: ({ messages }) => saveChat({ chatId: id, messages }),
      }),
    });
  }
```

Plus the parts not shown: no `createChat`, no `saveChat`, no database schema or migrations, and
no trimming when a chat outgrows the context window.

## Options

```ts
twigg(modelId, {
  externalId: "your-chat-id",   // or chatId: Twigg's own id
  chat: { namespace: "acme/user-42", title: "Billing question" }, // used when the chat is created
  messageId: message.id,        // useChat's message id: dedupes retries, keeps ids stable
  reasoningEffort: "low",        // off | low | medium | high | x_high | max
});
```

Any of these can be overridden per call with `providerOptions: { twigg: { ... } }`.

`modelId` is a Twigg catalogue name (`claude-sonnet-5-5`, `gpt-6-luna`, `fireworks/kimi-k3`; see
`await twigg.models()`). Gateway-style ids for first-party models, such as
`anthropic/claude-sonnet-5.5` or `google/gemini-3.1-flash-lite`, are matched to the catalogue
for you.

`createTwigg({ apiKey, baseURL, ... })` makes a provider with its own client. `twigg.client` is
the underlying [`@twigg/sdk`](https://www.npmjs.com/package/@twigg/sdk) client, for importing
history, usage reports and namespace configuration.

Each step's `providerMetadata.twigg` carries `runId`, `chatId`, `cost` and `costCurrency`.

## Users and chat lists

Put each user's chats in their own namespace, and check it when reading, since chat ids usually
come from the URL:

```ts
import { namespace, twigg } from "@twigg/ai-sdk";

const ns = namespace("users", session.user.id);            // "users/<id>", cleaned to valid characters

twigg(model, { externalId: id, chat: { namespace: ns } }); // Twigg refuses writes from another namespace
await twigg.loadChat(id, { namespace: ns });               // [] for someone else's chat
await twigg.listChats({ namespace: ns, limit: 30 });       // for the sidebar, newest first
```

## Stable message ids

Pass `messageId: message.id` and give the answer a matching id when streaming:

```ts
import { replyId } from "@twigg/ai-sdk";

toUIMessageStream({ stream: result.stream, generateMessageId: () => replyId(message.id) });
```

`loadChat` then returns every message under the id it streamed with, so anything you key by
message id (votes, feedback, bookmarks) survives a reload. The same `messageId` is the request's
idempotency key: a retried or duplicated request returns the first answer instead of running a
second turn.

## Compaction

When Twigg summarises earlier messages before a turn, the answer carries a `custom` part with
`kind: "twigg.compacting"`. Render it as a status line if you want one:

```tsx
if (part.type === "custom" && part.kind === "twigg.compacting") return <Status>Summarising earlier messages…</Status>;
```

## Regenerate and edit

The latest turn can be regenerated or edited. Pass useChat's `trigger` and `messageId` through to
the route, and let `turnTrigger()` read them:

```ts
// client
prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId }) => ({
  body: { id, message: messages.at(-1), trigger, messageId, ...body },
}),

// route
const { id, message, trigger, messageId } = await req.json();
model: twigg(model, { externalId: id, messageId: message.id, trigger: turnTrigger({ trigger, messageId, message }) }),
```

`regenerate()` answers the last prompt again; `sendMessage({ text, messageId })` on the last user
message replaces it. Both are destructive on Twigg: the old answer, and for an edit the old prompt,
are deleted. Only the latest turn can be rewound, so **offer these actions on the last messages
only**. For an older message the call fails with an `APICallError` (status 422) before anything is
sent; reload the chat with `loadChat` if the screen got out of step.

Pass `message` to `turnTrigger()` as well. useChat also sends `submit-message` with a `messageId`
when it continues a turn after a tool approval or a client-side tool output; with the message,
`turnTrigger()` can tell that apart from an edit. (The provider also never treats a request with
only tool results as an edit.)

## Twigg holds the conversation

Twigg is the source of truth. Changing `messages` on the client (`setMessages`, deleting a
message) does not change what Twigg stores, and the next turn still sees the stored history.
Regenerate and edit are the only ways to change it.

## Tools

Tools work as usual, with `execute` on the server or `addToolOutput` on the client. Inside a
tool loop each step sends Twigg only the tool results, and the calls and results are stored
with the chat, so `loadChat` returns them as tool parts.

`toolChoice` is passed through (`auto`, `none`, `required`, or a named tool). Claude models cannot
be forced to call a tool, so Twigg runs those turns as `auto` and the call carries a
`toolChoice` warning. If the model then answers in text, the AI SDK throws its usual
`ToolChoiceViolationError`, as it would for any provider that ignored the choice.

## Structured output

`Output.object()`, `Output.array()` and the other schema outputs use each model's native
structured outputs through Twigg. The JSON streams as ordinary text, and the AI SDK parses and
validates it as usual:

```ts
const { output } = await generateText({
  model: twigg("gpt-6-luna", { externalId: id }),
  output: Output.object({ schema: z.object({ name: z.string(), age: z.number() }) }),
  prompt: "Invent a person",
});
```

A model without structured outputs answers in free text and the call carries a `responseFormat`
warning. Twigg needs a schema whose root is an object; JSON mode with no schema is reported as
unsupported.

## Reasoning

The AI SDK's `reasoning` setting (`"low"`, `"high"`, `"xhigh"`, ...) maps to Twigg's reasoning
effort; the `reasoningEffort` provider option overrides it.

## Warnings, notices and errors

- **Warnings.** When a model cannot honour something the call asked for (structured output, a
  forced tool, a reasoning level, an attachment), the AI SDK gets a standard warning.
- **Notices.** Routine notes from Twigg, such as reasoning stripped on a model switch or the model
  a router chose, go to `providerMetadata.twigg.notices` instead of the warning log.
- **Errors** are the AI SDK's `APICallError`, with Twigg's `code`, `hint` and `details` in
  `data`, and a message that says what to do next. The Twigg client already retries rate limits,
  server errors and network failures (`maxRetries` on `createTwigg`, default 2, honouring
  Retry-After), so those reach the AI SDK as not retryable and are not retried a second time. A
  busy chat (409 `chat_busy`) is the one error the AI SDK retries.
- **Attachments** are checked against the model's limits (type, size, count) from the catalogue
  before anything is sent. One that does not fit fails with an `APICallError` (status 413, code
  `media_rejected`) naming the file and the limit, instead of reaching a model that cannot read
  it. URLs are downloaded by the AI SDK first and checked the same way.

## Not supported yet

- **Rewinding older turns.** Only the latest turn can be regenerated or edited (see above).
- **One-off calls.** A Twigg model is bound to a chat. For calls with no conversation (titles,
  classification), use any other provider.
- **Sampling settings.** `temperature`, `topP`, `topK`, `seed`, `stopSequences` and the penalties
  are not part of the Twigg API. They are reported as warnings and ignored.
- **Attachments in `loadChat`.** Images are sent to the model and stored, but `loadChat`
  returns the text of past messages only.
- **Message metadata on reload.** Metadata you attach while streaming, such as the model or
  cost, is not returned by `loadChat`.

## License

MIT
