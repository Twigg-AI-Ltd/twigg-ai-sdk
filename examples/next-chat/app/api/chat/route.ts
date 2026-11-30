import { twigg } from "@twigg/ai-sdk";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
} from "ai";
import { type ChatMessage, MODELS } from "@/lib/models";
import { NAMESPACE, tools } from "@/lib/server";

export const maxDuration = 60;

export async function POST(req: Request) {
  // The client sends only the new message (see prepareSendMessagesRequest in chat.tsx).
  const { id, message, model } = (await req.json()) as {
    id: string;
    message: ChatMessage;
    model: string;
  };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response("bad chat id", { status: 400 });
  if (!MODELS.some((m) => m.id === model)) return new Response("unknown model", { status: 400 });

  // In a real app, scope the id to the signed-in user, e.g. `${userId}:${id}`.
  const firstText = message.parts.find((p) => p.type === "text")?.text.trim().slice(0, 50);

  const result = streamText({
    // useChat's id is the Twigg external id: the chat is created on its first message.
    model: twigg(model, {
      externalId: id,
      chat: { namespace: NAMESPACE, ...(firstText ? { title: firstText } : {}) },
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
      messageMetadata: ({ part }) => {
        if (part.type === "finish-step") {
          const twiggMeta = part.providerMetadata?.twigg as { cost?: string | null } | undefined;
          cost += Number(twiggMeta?.cost ?? 0);
        }
        if (part.type === "start") return { model };
        if (part.type === "finish") return { model, cost };
      },
    }),
  });
}
