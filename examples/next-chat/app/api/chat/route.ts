import { replyId, turnTrigger, twigg } from "@twigg/ai-sdk";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
} from "ai";
import { type ChatMessage, MODELS } from "@/lib/models";
import { tools, userNamespace } from "@/lib/server";

export const maxDuration = 60;

export async function POST(req: Request) {
  // The client sends only the new message (see prepareSendMessagesRequest in chat.tsx).
  const { id, message, model, trigger, messageId } = (await req.json()) as {
    id: string;
    message: ChatMessage;
    model: string;
    trigger?: string;
    messageId?: string;
  };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response("bad chat id", { status: 400 });
  if (!MODELS.some((m) => m.id === model)) return new Response("unknown model", { status: 400 });

  const title = message.parts.find((p) => p.type === "text")?.text.trim().slice(0, 50);

  const result = streamText({
    model: twigg(model, {
      externalId: id, // useChat's id; the chat is created on its first message
      // Twigg refuses to write to an existing chat from another namespace.
      chat: { namespace: await userNamespace(), ...(title ? { title } : {}) },
      messageId: message.id, // a repeated request returns the first answer
      trigger: turnTrigger({ trigger, messageId, message }), // regenerate or edit the latest turn
    }),
    system: "You are a helpful assistant. Keep answers short.",
    messages: await convertToModelMessages([message], { tools }),
    tools,
    stopWhen: isStepCount(5),
  });

  let cost = 0;
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      originalMessages: [message],
      generateMessageId: () => replyId(message.id), // the id loadChat will give this answer
      messageMetadata: ({ part }) => {
        if (part.type === "finish-step") {
          const meta = part.providerMetadata?.twigg as { cost?: string | null } | undefined;
          cost += Number(meta?.cost ?? 0);
        }
        if (part.type === "start") return { model };
        if (part.type === "finish") return { model, cost };
      },
    }),
  });
}
