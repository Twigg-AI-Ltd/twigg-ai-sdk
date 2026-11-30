import { type HistoryPart, Twigg, TwiggError } from "@twigg/sdk";
import type { UIMessage } from "ai";

type Part = UIMessage["parts"][number];

/** A chat to read: your own id (a string or `{ externalId }`), or Twigg's `{ chatId }`. */
export type ChatTarget = string | { chatId: string } | { externalId: string };

export interface LoadChatOptions {
  client?: Twigg;
  /**
   * Only return the chat if it belongs to this namespace or one below it; otherwise behave as
   * if it does not exist. Use it whenever the chat id comes from a URL or the client, so one
   * user cannot read another's chat by guessing its id.
   */
  namespace?: string;
}

/**
 * Read a Twigg chat back as AI SDK `UIMessage`s, for `useChat({ messages })` on page load.
 * Returns `[]` when the chat does not exist yet.
 *
 * Each prompt becomes a user message. Everything the model did until the next prompt (text,
 * reasoning, tool calls and their results) becomes one assistant message, the way useChat
 * builds it while streaming. Tool parts are `tool-<name>`, matching tools passed to streamText.
 * User messages keep the id they were sent with (the `messageId` provider option); other
 * messages take the id of their first stored part, which never changes.
 */
export async function loadChat(target: ChatTarget, options: LoadChatOptions = {}): Promise<UIMessage[]> {
  const twigg = options.client ?? new Twigg();
  const ref = typeof target === "string" ? { externalId: target } : target;
  const query = { after_ordinal: -1, include_client_data: true } as const;

  try {
    if (options.namespace !== undefined) {
      const chat =
        "externalId" in ref
          ? await twigg.chats.getByExternalId(ref.externalId)
          : await twigg.chats.get(ref.chatId);
      const ns = chat.namespace ?? "";
      if (ns !== options.namespace && !ns.startsWith(`${options.namespace}/`)) return [];
    }
    const pages =
      "externalId" in ref
        ? twigg.chats.historyByExternalId(ref.externalId, query)
        : twigg.chats.history(ref.chatId, query);
    const parts: HistoryPart[] = [];
    for await (const part of pages) parts.push(part);
    return toUIMessages(parts);
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return [];
    throw error;
  }
}

export interface ChatListItem {
  /** The id to route by: the external id when the chat has one, else Twigg's id. */
  id: string;
  chatId: string;
  externalId: string | null;
  title: string | null;
  updatedAt: string;
}

/** The chats in a namespace (and below it), newest first, for a sidebar or history page. */
export async function listChats(
  options: { namespace?: string; limit?: number; client?: Twigg } = {},
): Promise<ChatListItem[]> {
  const twigg = options.client ?? new Twigg();
  const limit = options.limit ?? 50;
  const out: ChatListItem[] = [];
  for await (const c of twigg.chats.list(options.namespace ? { namespace: options.namespace } : {})) {
    out.push({
      id: c.external_id ?? c.id,
      chatId: c.id,
      externalId: c.external_id ?? null,
      title: c.title ?? null,
      updatedAt: c.updated_at,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Build a Twigg namespace from parts such as `("users", user.id)`. Namespaces allow lowercase
 * letters, digits, `_` and `-` in segments of up to 64 characters, so other characters become
 * `-` and long segments are cut. Different ids can map to the same segment (`Ab` and `ab`);
 * pass ids that are already unique in lowercase, or hash them, if that matters.
 */
export function namespace(...parts: string[]): string {
  return parts
    .flatMap((p) => p.split("/"))
    .map((s) => s.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 64))
    .filter(Boolean)
    .join("/");
}

/**
 * The id of the assistant message answering the user message `messageId`. Pass
 * `generateMessageId: () => replyId(message.id)` to `toUIMessageStream` so a streamed answer has
 * the id `loadChat` will give it later, and anything keyed by message id (votes, feedback)
 * survives a reload.
 */
export const replyId = (messageId: string) => `${messageId}-reply`;

export function toUIMessages(history: HistoryPart[]): UIMessage[] {
  const messages: UIMessage[] = [];
  let assistant: UIMessage | undefined;
  let lastUserId: string | undefined;
  const calls = new Map<string, Extract<Part, { toolCallId: string }>>();

  const assistantMessage = (partId: string) => {
    if (!assistant) {
      const id = lastUserId ? replyId(lastUserId) : partId;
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
        lastUserId = clientId;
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
