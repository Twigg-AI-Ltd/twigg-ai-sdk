# Is it simpler? Three comparisons

> **Note (2026-12-01):** written for the provider-only version of `@twigg/ai-sdk`
> (`externalId`, `loadChat`, `turnTrigger`, and the `next-chat`/`next-chat-sdk` examples, since
> removed). The recommended route for chat apps is now the native one, shown in
> `examples/no-database`; see `docs/native-integration.md`. The findings below still hold for the
> provider.

Run on 2026-11-30 against the production Twigg API. Line counts exclude blank lines and comments.

## 1. Vercel's chatbot template, ported to Twigg

`vercel/chatbot` (upstream a8989b5: AI SDK 7, Next 16, Postgres, Redis, Blob, Auth.js) is the
template most AI SDK developers know. The port moves conversations onto Twigg through
`@twigg/ai-sdk` and leaves everything else alone. Working copy:
`~/projects/scratch/vercel-compare/chatbot-twigg` (local git; the base commit is upstream, then
the port, then editing brought back on API 0.1.7).

**Diff against upstream: +278 / −722, net −444 lines**, with every upstream feature kept except
editing older messages. (Before editing came back: +252 / −756, net −504.)

| Removed | Replaced by |
| --- | --- |
| `Chat`, `Message_v2` and `Stream` tables, and 15 queries (`queries.ts` 591 → 259 lines) | `lib/twigg.ts`, 95 lines over the Twigg API |
| Loading history, saving the user message, saving finished messages, the tool-approval merge into stored rows | `twigg(model, { externalId, messageId })` and `twigg.loadChat` |
| Resumable-stream bookkeeping in the chat route (stream ids in Postgres) | nothing: a Twigg turn keeps running when the connection drops |
| Chat route: 470 → 366 lines | |

**Still needed after the port:**

- **Postgres** for users, votes, documents and suggestions.
- **Redis** for rate limits. The per-user message cap used to count rows in the Message table.
  Twigg's usage API is analytics-grade (24h minimum window, counts tool steps as runs), so the
  cap moved into the Redis limiter the template already has.
- **AI Gateway key** for titles, artifacts and suggestions. These are one-off calls with no
  conversation, and a Twigg model is bound to a chat. So the ported app needs a Twigg key *and* a
  gateway key.
- **A migration**: `Vote_v2` keys become text with no foreign keys, because message rows no longer
  exist.

**Changed:** editing works on the last user message only (Twigg rewinds the latest turn). The
template's own edit flow called `setMessages` then `regenerate()`, which on Twigg would answer the
old stored prompt again, so it now uses useChat's native `sendMessage({ text, messageId })`, and
the route passes useChat's `trigger` and `messageId` through `turnTrigger()`. Not yet checked
live: needs API 0.1.7 in production. The tool-approval flow still runs but is untested; no tool
in the template asks for approval.

**Checked end to end** (two guest users, dev server):
- Claude Haiku called the template's real weather tool.
- GPT-6 Luna recalled "Porto" from the previous turn.
- `/api/messages` rebuilt the chat with the same ids it streamed with.
- A vote on the reply was stored and still matched after the reload.
- `/api/history` listed the chat from Twigg.
- The second user got 403 on both reading and posting.

**Found by the port** and fixed in `@twigg/ai-sdk`:
- **Type conflict:** the package pinned `@ai-sdk/provider ^4.0.39`, which installs a second copy
  next to apps on early AI SDK 7 releases and fails to typecheck. The range is now `^4.0.0`.
- **Votes lost on reload:** assistant message ids changed on reload. `replyId()` fixes it.

## 2. Small chat app: `@twigg/ai-sdk` vs `@twigg/sdk` alone

Same features: model switcher, server-side tool, image upload, per-visitor namespaces, chat
list, cost per answer, reload restores the conversation.

| | `examples/next-chat` (AI SDK + `@twigg/ai-sdk`) | `examples/next-chat-sdk` (`@twigg/sdk` only) |
| --- | --- | --- |
| App code | 273 lines | 450 lines |
| Client chat component | 127 | 183 |
| Runtime deps | `ai`, `@ai-sdk/react`, `@twigg/ai-sdk`, next, react, zod | `@twigg/sdk`, next, react, zod |

**Without the AI SDK, you hand-write:**
- the stream format between route and browser;
- client message state, including optimistic messages and stop;
- converting files to base64;
- mapping history back to messages;
- summing cost across tool steps.

**What's simpler without it:**
- `runToolsByExternalId` is the whole tool loop in one call.
- Idempotency and `client_data` are plain request fields.
- No `UIMessage` typing.

**Gap in `@twigg/sdk`:** the browser stream helper covers a single turn, and the tool runner has
no `toResponse()`. So a server-side tool loop can't be forwarded to the browser without custom
code.

## 3. Against the AI SDK persistence guide

The guide's chat store (createChat, loadChat, saveChat, ids, validation) becomes two calls. See
the diff in `packages/ai-sdk/README.md`.

## Conclusions

1. **For AI SDK users, the provider is the right route.** It removes the conversation layer (500
   lines and three tables in the template) and keeps `useChat`. Telling them to switch to
   `@twigg/sdk` means rewriting the client state they already have, which is about 65% more
   code in the small app.
2. **For anyone not building a React chat UI** (bots, cron agents, scripts), `@twigg/sdk` is
   simpler: no AI SDK, and the tool loop is one call.
3. **The honest headline for the template** is "delete your chat and message tables", not
   "delete your database". Users, votes, documents and rate limits stay.
4. **The main gaps** are append-only chats (no edit/regenerate) and one-off calls that need a
   second provider. Truncating a chat after a given message (or forking a chat at one) is the
   API feature that would close the first; that's what most chat UIs expect.
