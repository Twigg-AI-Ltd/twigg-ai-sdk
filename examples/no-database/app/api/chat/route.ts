import {
  ChatRequestError,
  readChatRequest,
  toUIMessageStreamResponse,
} from '@twigg/ai-sdk';
import { twigg, visitorNamespace } from '@util/twigg';
import { after } from 'next/server';

export async function POST(req: Request) {
  // The new message, a regenerate or an edit, worked out against what Twigg has stored.
  // Nothing to load or save: Twigg holds the chat, and creates it on its first message.
  let chat;
  try {
    chat = await readChatRequest(req, twigg, {
      namespace: await visitorNamespace(),
    });
  } catch (error) {
    if (error instanceof ChatRequestError) return error.toResponse();
    throw error;
  }

  const run = twigg.responses.runToolsByExternalId(
    chat.id,
    { ...chat.request, model: 'gpt-6-luna' },
  );

  return toUIMessageStreamResponse(run, {
    chat,
    messageMetadata: () => ({ createdAt: Date.now() }),
    // The turn finishes and is stored even if the browser leaves; a reload shows it.
    waitUntil: after,
  });
}
