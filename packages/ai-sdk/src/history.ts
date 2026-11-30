import { type HistoryPart, Twigg, TwiggError } from "@twigg/sdk";
import type { UIMessage } from "ai";

type Part = UIMessage["parts"][number];

/**
 * Read a Twigg chat back as AI SDK `UIMessage`s, for `useChat({ messages })` on page load.
 * Returns `[]` when the chat does not exist yet.
 *
 * Each prompt becomes a user message. Everything the model did until the next prompt (text,
 * reasoning, tool calls and their results) becomes one assistant message, the way useChat
 * builds it while streaming. Tool parts are `tool-<name>`, matching tools passed to streamText.
 */
export async function loadChat(
  target: { chatId: string } | { externalId: string },
  options: { client?: Twigg } = {},
): Promise<UIMessage[]> {
  const twigg = options.client ?? new Twigg();
  const query = { after_ordinal: -1, include_client_data: true } as const;
  const pages =
    "externalId" in target
      ? twigg.chats.historyByExternalId(target.externalId, query)
      : twigg.chats.history(target.chatId, query);

  const parts: HistoryPart[] = [];
  try {
    for await (const part of pages) parts.push(part);
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return [];
    throw error;
  }
  return toUIMessages(parts);
}

export function toUIMessages(history: HistoryPart[]): UIMessage[] {
  const messages: UIMessage[] = [];
  let assistant: UIMessage | undefined;
  const calls = new Map<string, Extract<Part, { toolCallId: string }>>();

  const assistantMessage = (id: string) => {
    if (!assistant) {
      assistant = { id, role: "assistant", parts: [{ type: "step-start" }] };
      messages.push(assistant);
    }
    return assistant;
  };

  for (const h of history) {
    const p = h.part;
    switch (p.type) {
      case "prompt": {
        assistant = undefined;
        const clientId = (h.client_data as { messageId?: string } | null | undefined)?.messageId;
        messages.push({ id: clientId ?? h.id, role: "user", parts: [{ type: "text", text: p.text ?? "" }] });
        break;
      }
      case "message":
        if (p.text) assistantMessage(h.id).parts.push({ type: "text", text: p.text, state: "done" });
        if (p.refusal) assistantMessage(h.id).parts.push({ type: "text", text: p.refusal, state: "done" });
        break;
      case "reasoning":
        if (p.text) assistantMessage(h.id).parts.push({ type: "reasoning", text: p.text, state: "done" });
        break;
      case "tool_call": {
        const part = {
          type: `tool-${p.tool_name}`,
          toolCallId: p.tool_use_id,
          state: "input-available",
          input: parseJson(p.arguments),
        } as Extract<Part, { toolCallId: string }>;
        calls.set(p.tool_use_id, part);
        assistantMessage(h.id).parts.push(part);
        break;
      }
      case "tool_result": {
        const call = calls.get(p.tool_use_id) as Record<string, unknown> | undefined;
        if (!call) break;
        if (p.is_error) {
          call.state = "output-error";
          call.errorText = p.text;
        } else {
          call.state = "output-available";
          call.output = parseJson(p.text);
        }
        // A tool result means the model's next text belongs to a new step.
        const msg = assistantMessage(h.id);
        if (msg.parts.at(-1)?.type !== "step-start") msg.parts.push({ type: "step-start" });
        break;
      }
    }
  }
  // Drop trailing step-starts that no content followed.
  for (const m of messages)
    while (m.parts.length > 1 && m.parts.at(-1)?.type === "step-start") m.parts.pop();
  return messages;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
