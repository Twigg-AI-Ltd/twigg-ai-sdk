# What changed from Vercel's example

Each file here next to its counterpart in Vercel's [`examples/next`](https://github.com/vercel/ai/tree/main/examples/next). Red lines are Vercel's, green lines are this example's. The UI files not listed are unchanged, apart from small fixes noted in the [README](README.md).

| File | Vercel | Here |
| --- | --- | --- |
| [`util/chat-store.ts`](#utilchat-storets) | 103 | deleted |
| [`util/twigg.ts`](#utiltwiggts) | – | 17 |
| [`app/api/chat/route.ts`](#appapichatroutets) | 95 | 30 |
| [`app/api/chat/[id]/stream/route.ts`](#appapichatidstreamroutets) | 33 | 25 |
| [`app/chat/[chatId]/page.tsx`](#appchatchatidpagetsx) | 26 | 39 |
| [`app/chat/[chatId]/chat.tsx`](#appchatchatidchattsx) | 94 | 77 |
| [`proxy.ts`](#proxyts) | – | 23 |
| [`util/chat-schema.ts`](#utilchat-schemats) | 14 | 7 |
| [`app/page.tsx`](#apppagetsx) | 5 | 9 |
| [`package.json`](#packagejson) | 32 | 29 |
| **Total** | **370** | **227** |

Non-blank lines. Vercel's version also needs Redis and, in a real app, a database.

## `util/chat-store.ts`

The chat store: `createChat`, `readChat`, `saveChat`, `appendMessageToChat`, written against JSON files, with a note to use a real database. **Deleted.** Twigg stores every message.

Deleted (103 lines). [Vercel's version](https://github.com/vercel/ai/blob/main/examples/next/util/chat-store.ts).

## `util/twigg.ts`

Its replacement: the Twigg client, and a namespace per visitor.

New file (17 lines): [`util/twigg.ts`](util/twigg.ts)

```ts
// Replaces util/chat-store.ts: there is no store. Twigg keeps every chat.
import { namespace } from '@twigg/ai-sdk';
import { Twigg } from '@twigg/sdk';
import { cookies } from 'next/headers';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Reads TWIGG_API_KEY from the environment.
export const twigg = new Twigg();

/**
 * This visitor's namespace: their chats are created, listed and read only inside it, so nobody
 * can open someone else's chat by guessing its URL. A real app would use its signed-in user.
 */
export async function visitorNamespace(): Promise<string> {
  const uid = (await cookies()).get('uid')?.value;
  // The browser sends the cookie, so check it is one proxy.ts issued.
  if (!uid || !UUID.test(uid)) throw new Error('no valid uid cookie; proxy.ts sets it');
  return namespace(process.env.TWIGG_NAMESPACE ?? 'no-database-demo', uid);
}
```

## `app/api/chat/route.ts`

The chat route. No loading, splicing or saving, no copying the stream into Redis, no polling for Stop. `readChatRequest` works out the turn (new message, regenerate or edit) against what Twigg has stored.

```diff
@@ -1,108 +1,33 @@
-import type { MyUIMessage } from '@/util/chat-schema';
-import { readChat, saveChat } from '@util/chat-store';
 import {
-  convertToModelMessages,
-  createUIMessageStreamResponse,
-  generateId,
-  streamText,
-  toUIMessageStream,
-} from 'ai';
+  ChatRequestError,
+  readChatRequest,
+  toUIMessageStreamResponse,
+} from '@twigg/ai-sdk';
+import { twigg, visitorNamespace } from '@util/twigg';
 import { after } from 'next/server';
-import { createResumableStreamContext } from 'resumable-stream';
-import throttle from 'throttleit';
 
 export async function POST(req: Request) {
-  const {
-    message,
-    id,
-    trigger,
-    messageId,
-  }: {
-    message: MyUIMessage | undefined;
-    id: string;
-    trigger: 'submit-message' | 'regenerate-message';
-    messageId: string | undefined;
-  } = await req.json();
-
-  const chat = await readChat(id);
-  let messages: MyUIMessage[] = chat.messages;
-
-  if (trigger === 'submit-message') {
-    if (messageId != null) {
-      const messageIndex = messages.findIndex(m => m.id === messageId);
-
-      if (messageIndex === -1) {
-        throw new Error(`message ${messageId} not found`);
-      }
-
-      messages = messages.slice(0, messageIndex);
-      messages.push(message!);
-    } else {
-      messages = [...messages, message!];
-    }
-  } else if (trigger === 'regenerate-message') {
-    const messageIndex =
-      messageId == null
-        ? messages.length - 1
-        : messages.findIndex(message => message.id === messageId);
-
-    if (messageIndex === -1) {
-      throw new Error(`message ${messageId} not found`);
-    }
-
-    // set the messages to the message before the assistant message
-    messages = messages.slice(
-      0,
-      messages[messageIndex].role === 'assistant'
-        ? messageIndex
-        : messageIndex + 1,
-    );
+  // The new message, a regenerate or an edit, worked out against what Twigg has stored.
+  // Nothing to load or save: Twigg holds the chat, and creates it on its first message.
+  let chat;
+  try {
+    chat = await readChatRequest(req, twigg, {
+      namespace: await visitorNamespace(),
+    });
+  } catch (error) {
+    if (error instanceof ChatRequestError) return error.toResponse();
+    throw error;
   }
 
-  // save the user message
-  saveChat({ id, messages, activeStreamId: null });
-
-  const userStopSignal = new AbortController();
-
-  const result = streamText({
-    model: 'openai/gpt-6-luna',
-    messages: await convertToModelMessages(messages),
-    abortSignal: userStopSignal.signal,
-    // throttle reading from chat store to max once per second
-    onChunk: throttle(async () => {
-      const { canceledAt } = await readChat(id);
-      if (canceledAt) {
-        userStopSignal.abort();
-      }
-    }, 1000),
-    onAbort: () => {
-      console.log('aborted');
-    },
-  });
-
-  return createUIMessageStreamResponse({
-    stream: toUIMessageStream({
-      stream: result.stream,
-      originalMessages: messages,
-      generateMessageId: generateId,
-      messageMetadata: ({ part }) => {
-        if (part.type === 'start') {
-          return { createdAt: Date.now() };
-        }
-      },
-      onFinish: ({ messages }) => {
-        saveChat({ id, messages, activeStreamId: null });
-      },
-    }),
-    async consumeSseStream({ stream }) {
-      const streamId = generateId();
-
-      // send the sse stream into a resumable stream sink as well:
-      const streamContext = createResumableStreamContext({ waitUntil: after });
-      await streamContext.createNewResumableStream(streamId, () => stream);
+  const run = twigg.responses.runToolsByExternalId(
+    chat.id,
+    { ...chat.request, model: 'gpt-6-luna' },
+  );
 
-      // update the chat with the streamId
-      saveChat({ id, activeStreamId: streamId });
-    },
+  return toUIMessageStreamResponse(run, {
+    chat,
+    messageMetadata: () => ({ createdAt: Date.now() }),
+    // The turn finishes and is stored even if the browser leaves; a reload shows it.
+    waitUntil: after,
   });
 }
```

## `app/api/chat/[id]/stream/route.ts`

Resume and stop. Upstream looks up the active stream id in the chat file and replays it from Redis. Twigg knows which turn is running, so there is nothing to keep.

```diff
@@ -1,43 +1,31 @@
-import { readChat, saveChat } from '@util/chat-store';
-import { UI_MESSAGE_STREAM_HEADERS } from 'ai';
-import { after } from 'next/server';
-import { createResumableStreamContext } from 'resumable-stream';
+import { resumeUIMessageStream, stopChat } from '@twigg/ai-sdk';
+import { twigg, visitorNamespace } from '@util/twigg';
 
+// GET route to resume a turn still running after a reload: Twigg knows which run is live, so
+// there is no stream store. The answer arrives whole once the turn has finished.
 export async function GET(
   request: Request,
   { params }: { params: Promise<{ id: string }> },
 ) {
   const { id } = await params;
 
-  const chat = await readChat(id);
-
-  if (chat.activeStreamId == null) {
-    // no content response when there is no active stream
-    return new Response(null, { status: 204 });
-  }
-
-  const streamContext = createResumableStreamContext({
-    waitUntil: after,
+  // no content response when there is no active turn
+  return resumeUIMessageStream(twigg, id, {
+    namespace: await visitorNamespace(),
+    messageMetadata: () => ({ createdAt: Date.now() }),
   });
-
-  return new Response(
-    await streamContext.resumeExistingStream(chat.activeStreamId),
-    { headers: UI_MESSAGE_STREAM_HEADERS },
-  );
 }
 
-// DELETE route to stop the stream
+// DELETE route to stop the stream: Twigg stops the turn, and the answer so far is kept.
 export async function DELETE(
   request: Request,
   { params }: { params: Promise<{ id: string }> },
 ) {
   const { id } = await params;
 
-  const chat = await readChat(id);
-
   console.log('canceling stream for chat', id);
 
-  await saveChat({ ...chat, canceledAt: Date.now() });
+  await stopChat(twigg, id, { namespace: await visitorNamespace() });
 
   return new Response(null, { status: 200 });
 }
```

## `app/chat/[chatId]/page.tsx`

Loading a chat on reload: `loadUIMessages` and `listChats` in place of `readChat` and `readAllChats`.

```diff
@@ -1,4 +1,11 @@
-import { readAllChats, readChat } from '@util/chat-store';
+import type { MyUIMessage } from '@/util/chat-schema';
+import {
+  dropRunningAnswer,
+  isChatRunning,
+  listChats,
+  loadUIMessages,
+} from '@twigg/ai-sdk';
+import { twigg, visitorNamespace } from '@util/twigg';
 import Link from 'next/link';
 import Chat from './chat';
 
@@ -6,13 +13,20 @@ export default async function Page(props: {
   params: Promise<{ chatId: string }>;
 }) {
   const { chatId } = await props.params; // get the chat ID from the URL
-  const chatData = await readChat(chatId); // load the chat
-  const chats = await readAllChats(); // load all chats
+  const namespace = await visitorNamespace();
 
-  // filter to 5 most recent chats
-  const recentChats = chats
-    .sort((a, b) => b.createdAt - a.createdAt)
-    .slice(0, 5);
+  // load the chat from Twigg (a new id, or someone else's, loads as empty)
+  // a turn still running (say, a reload cut it off) is resumed; its answer streams in whole.
+  // Checked before loading, so a turn that ends in between is not lost.
+  const resume = await isChatRunning(twigg, chatId, { namespace });
+  let messages = (await loadUIMessages(twigg, chatId, {
+    namespace,
+    messageMetadata: ({ createdAt }) => ({ createdAt: Date.parse(createdAt) }),
+  })) as MyUIMessage[];
+  if (resume) messages = dropRunningAnswer(messages);
+
+  // the 5 most recent chats
+  const recentChats = await listChats(twigg, { namespace, limit: 5 });
 
   return (
     <div>
@@ -23,7 +37,7 @@ export default async function Page(props: {
           </li>
         ))}
       </ul>
-      <Chat chatData={chatData} resume={chatData.activeStreamId !== null} />;
+      <Chat chatData={{ id: chatId, messages }} resume={resume} />
     </div>
   );
 }
```

## `app/chat/[chatId]/chat.tsx`

The client: the hand-written `prepareSendMessagesRequest` becomes `twiggRequest`.

```diff
@@ -3,6 +3,7 @@
 import { invalidateRouterCache } from '@/app/actions';
 import type { MyUIMessage } from '@/util/chat-schema';
 import { useChat } from '@ai-sdk/react';
+import { twiggRequest } from '@twigg/ai-sdk';
 import { DefaultChatTransport } from 'ai';
 import { useEffect, useRef } from 'react';
 import ChatInput from './chat-input';
@@ -19,35 +20,14 @@ export default function ChatComponent({
 }) {
   const inputRef = useRef<HTMLInputElement>(null);
 
-  const { status, sendMessage, messages, regenerate, stop } = useChat({
+  const { status, sendMessage, messages, regenerate } = useChat<MyUIMessage>({
     id: chatData.id,
     messages: chatData.messages,
     resume,
+    // Twigg holds the history, so only the chat id, the latest message and the trigger
+    // are sent, for new messages and regenerates alike.
     transport: new DefaultChatTransport({
-      prepareSendMessagesRequest: ({ id, messages, trigger, messageId }) => {
-        switch (trigger) {
-          case 'regenerate-message':
-            // omit messages data transfer, only send the messageId:
-            return {
-              body: {
-                trigger: 'regenerate-message',
-                id,
-                messageId,
-              },
-            };
-
-          case 'submit-message':
-            // only send the last message to the server to limit the request size:
-            return {
-              body: {
-                trigger: 'submit-message',
-                id,
-                message: messages[messages.length - 1],
-                messageId,
-              },
-            };
-        }
-      },
+      prepareSendMessagesRequest: twiggRequest,
     }),
     onFinish(options) {
       console.log('onFinish', options);
@@ -76,6 +56,8 @@ export default function ChatComponent({
         <Message
           key={message.id}
           message={message}
+          // Twigg regenerates and edits the latest turn only.
+          isLatestPrompt={message.id === messages.findLast(m => m.role === 'user')?.id}
           regenerate={regenerate}
           sendMessage={sendMessage}
           status={status}
```

## `proxy.ts`

New: a cookie per visitor, so each visitor sees only their own chats. Upstream has no access control.

New file (23 lines): [`proxy.ts`](proxy.ts)

```ts
import { type NextRequest, NextResponse } from 'next/server';

/**
 * Give each visitor an anonymous id, so their chats live in their own Twigg namespace. A real
 * app would use its signed-in user instead. The cookie is also set on this request, so the
 * first render already sees it.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function proxy(request: NextRequest) {
  // Keep a cookie this proxy issued; replace anything else, so a visitor cannot pick theirs.
  if (UUID.test(request.cookies.get('uid')?.value ?? '')) return NextResponse.next();
  const uid = crypto.randomUUID();
  request.cookies.set('uid', uid);
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.cookies.set('uid', uid, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 365,
    path: '/',
  });
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
```

## `util/chat-schema.ts`

The message type: no chat record to describe.

```diff
@@ -8,11 +8,3 @@ export const myMessageMetadataSchema = z.object({
 export type MyMessageMetadata = z.infer<typeof myMessageMetadataSchema>;
 
 export type MyUIMessage = UIMessage<MyMessageMetadata, UIDataTypes>;
-
-export type ChatData = {
-  id: string;
-  messages: MyUIMessage[];
-  createdAt: number;
-  activeStreamId: string | null;
-  canceledAt: number | null;
-};
```

## `app/page.tsx`

New chat: a fresh id, no record to create first.

```diff
@@ -1,6 +1,11 @@
 import { generateId } from 'ai';
 import Chat from './chat/[chatId]/chat';
 
+// A fresh chat id per visit. Prerendered, every visitor would share the id generated at build
+// time, and Twigg would refuse the second visitor's first message (the id is taken, in another
+// visitor's namespace).
+export const dynamic = 'force-dynamic';
+
 export default async function ChatPage() {
   return <Chat chatData={{ id: generateId(), messages: [] }} isNewChat />;
 }
```

## `package.json`

Dependencies: `resumable-stream`, `throttleit` and `@vercel/blob` go; `@twigg/ai-sdk` and `@twigg/sdk` come in.

```diff
@@ -1,32 +1,29 @@
 {
-  "name": "@example/next",
-  "version": "0.0.0",
+  "name": "twigg-no-database",
   "private": true,
   "scripts": {
     "dev": "next dev",
     "build": "next build",
     "start": "next start",
-    "lint": "ultracite check"
+    "check": "tsc --noEmit"
   },
   "dependencies": {
-    "@ai-sdk/react": "workspace:*",
-    "@vercel/blob": "^0.26.0",
-    "ai": "workspace:*",
-    "next": "^16.4.6",
-    "react": "^18.3.1",
-    "react-dom": "^18.3.1",
-    "react-markdown": "9.0.1",
-    "resumable-stream": "^2.2.12",
-    "throttleit": "2.1.0",
-    "zod": "4.6.7"
+    "@ai-sdk/react": "4.0.190",
+    "@twigg/ai-sdk": "workspace:*",
+    "@twigg/sdk": "^0.6.0",
+    "ai": "7.0.185",
+    "next": "16.4.6",
+    "react": "19.3.1",
+    "react-dom": "19.3.1",
+    "zod": "^4.1.0"
   },
   "devDependencies": {
-    "@types/node": "22.19.19",
-    "@types/react": "^18.3.28",
-    "@types/react-dom": "^18.3.7",
-    "autoprefixer": "^10.5.0",
-    "postcss": "^8.5.14",
-    "tailwindcss": "^3.4.19",
-    "typescript": "npm:@typescript/typescript6@6.0.2"
+    "@types/node": "^22.0.0",
+    "@types/react": "^19.0.0",
+    "@types/react-dom": "^19.0.0",
+    "autoprefixer": "^10.4.20",
+    "postcss": "^8.4.49",
+    "tailwindcss": "^3.4.17",
+    "typescript": "^5.9.0"
   }
 }
```

---

Vercel's code is from [vercel/ai](https://github.com/vercel/ai) `examples/next`, Apache-2.0.
