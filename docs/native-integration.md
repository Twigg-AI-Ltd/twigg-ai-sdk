# Native integration: `@twigg/sdk` on the server, `useChat` on the client

Status: implemented 2026-12-01 as `@twigg/ai-sdk` (native route at the root, provider at `/provider`), on `@twigg/sdk` 0.6. The shipped API differs in places (`readChatRequest(req, twigg)`, plain functions, `stopChat`, `resumeUIMessageStream`); the README is the reference.

## Why

`@twigg/ai-sdk` makes Twigg a provider inside `streamText`. The AI SDK's call contract is
stateless (every call carries a full prompt array), so a stateful backend has to guess what is new,
and users have to learn about a dozen Twigg concepts to wire useChat correctly (external ids,
message ids, `turnTrigger`, `replyId`, `originalMessages`, ...). It works, but it reads as a
workaround.

What Vercel users actually depend on is the **UI layer**: `useChat`, AI Elements, assistant-ui.
None of those care what the server runs; they read the AI SDK's documented
[UI message stream protocol](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol) (SSE, header
`x-vercel-ai-ui-message-stream: v1`), which custom backends already produce. Our own comparison
(`docs/comparison.md`) found the UI side is where the code goes without the AI SDK: 450 lines in
`next-chat-sdk` against 273 in `next-chat`, none of it in the model call.

So: keep Twigg's own stateful API on the server, speak useChat's protocol to the browser.

## Positioning

| You have | Route |
| --- | --- |
| A new chat app on Vercel | **`@twigg/sdk` + `useChat`** (this design). The recommended route. |
| An existing AI SDK app (`streamText`, agents, `Output`, telemetry) | `@twigg/ai-sdk`, the provider. The on-ramp: small diff, delete your chat tables. |
| Bots, jobs, scripts, no React | `@twigg/sdk` alone, as today. |

The pitch to Vercel users stays "the persistence guide, minus the database":

| AI SDK persistence guide | Native Twigg route |
| --- | --- |
| `createChat()` | nothing: the chat is created on its first message |
| `loadChat(id)` reading rows | `twigg.chats.loadUIMessages(id)` |
| `saveChat()` in `onFinish` | nothing: Twigg stores the turn as it runs |
| send all messages, trim to fit | send the new message; Twigg assembles and compacts |

## What a user writes

```ts
// app/api/chat/route.ts
import { Twigg, tool } from "@twigg/sdk";
import { readChatRequest } from "@twigg/sdk/ui";

const twigg = new Twigg();

export async function POST(req: Request) {
  const chat = await readChatRequest(req); // id, the new input, regenerate/edit, approvals
  const run = twigg.responses.runToolsByExternalId(chat.id, {
    ...chat.request, // input, trigger, message_id, client_data, idempotency key
    model: "claude-sonnet-5-5",
    system: "You are a helpful assistant.",
    tools: [weather], // @twigg/sdk tool(), zod schemas work as they do today
    chat: { namespace: await userNamespace() },
  }, { signal: req.signal }); // abort = Twigg abort
  return run.toUIMessageStreamResponse({ messageId: chat.replyId });
}

// app/chat/[id]/page.tsx
const messages = await twigg.chats.loadUIMessages(id, { namespace });
return <Chat id={id} initialMessages={messages} />;

// app/chat/[id]/chat.tsx
import { twiggRequest } from "@twigg/sdk/ui";
useChat({ id, messages, transport: new DefaultChatTransport({ api: "/api/chat", prepareSendMessagesRequest: twiggRequest }) });
```

Four Twigg names (`readChatRequest`, `runToolsByExternalId`, `toUIMessageStreamResponse`,
`loadUIMessages`) plus `twiggRequest` on the client. No message-id plumbing, no trigger mapping, no
prompt array.

## Surface in `@twigg/sdk`

New subpath `@twigg/sdk/ui`, zero runtime dependencies like the rest of the SDK. Types are
structural copies of the AI SDK's `UIMessage` and `UIMessageChunk`, so `ai` is not required;
a type test in CI checks they stay assignable to the real ones.

| Name | Where | Does |
| --- | --- | --- |
| `ResponseStream.toUIMessageStream(opts)` / `.toUIMessageStreamResponse(opts)` | server | one turn as UI stream chunks / a `Response` with the protocol headers |
| `ToolRunner.toUIMessageStream(opts)` / `.toUIMessageStreamResponse(opts)` | server | the whole tool loop as one assistant message (`start-step` per turn) |
| `readChatRequest(req)` | server | parse useChat's body into `{ id, request, replyId, trigger }` (see below) |
| `chats.loadUIMessages(target, { namespace })` | server | history as `UIMessage[]` (moved from `@twigg/ai-sdk`'s `toUIMessages`) |
| `toUIMessages(history)` | anywhere | the pure mapping, for custom loaders |
| `twiggRequest` | client | a `prepareSendMessagesRequest` sending `{ id, message, trigger, messageId }` |

`readChatRequest` owns everything the provider makes users wire by hand:
- the new user message → a `prompt` part (text, files from data URLs → base64 `media`, checked
  with `media.check`), with `client_data.messageId` and an idempotency key from the message id;
- `regenerate-message` → `trigger: "regenerate"` with the last prompt's part id;
- `submit-message` + `messageId` of a user message → `trigger: "edit"`;
- an assistant message with tool outputs or approval responses → `tool_result` parts (an
  approval runs the tool on the server first; a denial becomes an `is_error` result);
- validation: the message must be `user` (or an assistant message carrying only tool outputs /
  approvals for calls Twigg has pending), so a client cannot plant system or forged tool messages.

## Event mapping

Mostly the provider's existing `doStream` mapping, retargeted at UI chunks.

| Twigg | UI message stream |
| --- | --- |
| stream opens | `start` (messageId = reply id, metadata `{ model }`) |
| each turn of the tool loop | `start-step` … `finish-step` |
| `block_start` / `delta` / `block_stop` text, refusal | `text-start` / `text-delta` / `text-end` |
| reasoning blocks | `reasoning-start` / `reasoning-delta` / `reasoning-end` |
| tool call blocks | `tool-input-start` / `tool-input-delta` / `tool-input-available` |
| local tool result (`tool_result` runner event) | `tool-output-available` / `tool-output-error` |
| tool with no local handler (client-side tool) | `tool-input-available`, then `finish`; the client's `addToolOutput` re-sends |
| tool marked `needsApproval` | `tool-approval-request`, then `finish` |
| `compacting` | `data-twigg-compacting` (transient) |
| `done` | `message-metadata` `{ model, cost, costCurrency }` then `finish` with finishReason |
| `recovered` | the missing blocks as whole parts, then `finish` |
| `error` / thrown | `error` with `errorText` that says what to do next |
| request aborted | Twigg abort endpoint, `abort` chunk |

## Feature coverage

| Feature | Phase | Notes |
| --- | --- | --- |
| Text, reasoning, server-side tools, attachments, model per turn | 1 | |
| Regenerate / edit (latest turn), abort, idempotent retries, errors | 1 | |
| Compaction status, cost in metadata while streaming | 1 | |
| `loadUIMessages` with attachments | 1 | `include=full` returns base64; consider a size cap or a media URL endpoint |
| Client-side tools (`addToolOutput`) | 2 | runner already stops with `unhandled_tool_calls` |
| Tool approvals (`needsApproval`) | 2 | runner needs an approval stop; pending approval must survive reload |
| Model and cost per message after reload | 3 | **API**: history parts carry no run id/model/cost |
| Streamed answers keeping their Twigg part ids | 3 | **API**: part ids on `block_start` |

## Effect on this repo

- `@twigg/ai-sdk` keeps working; `toUIMessages`/`loadChat` move to the SDK and the provider
  re-exports them, so there is one mapping.
- `examples/next-chat-sdk` is rewritten on the new surface and becomes the main demo. Expected size:
  about that of `next-chat` (its client component becomes plain `useChat`); the route shrinks to the
  sketch above.
- README and `docs/vercel-ai-pr` lead with the native route; the provider is "for existing AI SDK
  apps".

## Open questions

1. **Package location.** `@twigg/sdk/ui` subpath (one install, the SDK owns its protocol mapping)
   versus a separate `@twigg/ui`. Recommendation: subpath.
2. **Protocol coupling.** The UI stream is `v1` across AI SDK 5–7; a v2 would need a second mapping.
   Pin the version in the header and test against the current `ai` in CI.
3. **API asks**: part ids in `block_start`; run id (or model/cost) on history parts; `client_data` on
   import parts so migrated messages keep their UI ids.
4. **Approval state on reload**: where a pending approval lives (Twigg chat state vs `client_data`).
