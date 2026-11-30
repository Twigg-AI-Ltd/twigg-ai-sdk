import "server-only";
import { type HistoryPart, Twigg, TwiggError, tool } from "@twigg/sdk";
import { cookies } from "next/headers";
import { z } from "zod";
import { type Message, parseJson, replyId } from "./messages";

export const twigg = new Twigg(); // reads TWIGG_API_KEY

/** This visitor's namespace. Their chats are created, listed and read only inside it. */
export async function userNamespace(): Promise<string> {
  const uid = (await cookies()).get("uid")?.value;
  if (!uid) throw new Error("no uid cookie; proxy.ts sets it");
  // Namespace segments allow a-z, 0-9, _ and -.
  const base = process.env.TWIGG_NAMESPACE ?? "next-chat-demo";
  return `${base}/u/${uid.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}`;
}

export const weather = tool({
  name: "weather",
  description: "Current weather for a city",
  input: z.object({ city: z.string() }),
  // A stand-in for a real API, so the demo needs no extra keys.
  run: ({ city }) => {
    const seed = [...city.toLowerCase()].reduce((n, c) => n + c.charCodeAt(0), 0);
    return { city, celsius: (seed % 30) + 2, sky: ["sunny", "cloudy", "rain"][seed % 3] };
  },
});

/** The chat as messages, or [] if it does not exist or belongs to another namespace. */
export async function loadChat(externalId: string, namespace: string): Promise<Message[]> {
  try {
    const chat = await twigg.chats.getByExternalId(externalId);
    if (chat.namespace !== namespace) return [];
    const parts: HistoryPart[] = [];
    for await (const part of twigg.chats.historyByExternalId(externalId, {
      after_ordinal: -1,
      include_client_data: true,
    }))
      parts.push(part);
    return toMessages(parts);
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return [];
    throw error;
  }
}

/** Each prompt is a user message; everything after it until the next prompt is the answer. */
function toMessages(history: HistoryPart[]): Message[] {
  const messages: Message[] = [];
  const tools = new Map<string, Extract<Message["parts"][number], { type: "tool" }>>();
  let answer: Message | undefined;
  let userId: string | undefined;

  const reply = (partId: string) => {
    if (!answer) {
      answer = { id: userId ? replyId(userId) : partId, role: "assistant", parts: [] };
      messages.push(answer);
    }
    return answer;
  };

  for (const h of history) {
    const p = h.part;
    if (p.type === "prompt") {
      userId = (h.client_data as { messageId?: string } | null | undefined)?.messageId ?? h.id;
      answer = undefined;
      messages.push({ id: userId, role: "user", parts: [{ type: "text", text: p.text ?? "" }] });
    } else if (p.type === "message" && (p.text || p.refusal)) {
      reply(h.id).parts.push({ type: "text", text: p.text || p.refusal || "" });
    } else if (p.type === "reasoning" && p.text) {
      reply(h.id).parts.push({ type: "reasoning", text: p.text });
    } else if (p.type === "tool_call") {
      const part = { type: "tool" as const, id: p.tool_use_id, name: p.tool_name, input: parseJson(p.arguments) };
      tools.set(p.tool_use_id, part);
      reply(h.id).parts.push(part);
    } else if (p.type === "tool_result") {
      const call = tools.get(p.tool_use_id);
      if (call) Object.assign(call, { output: parseJson(p.text), isError: p.is_error });
    }
  }
  return messages;
}
