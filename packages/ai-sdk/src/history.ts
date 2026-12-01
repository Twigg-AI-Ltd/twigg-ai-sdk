// Twigg history as AI SDK UIMessages, for useChat({ messages }) on page load.
import { type AnyTool, type HistoryPart, type Twigg, TwiggError } from "@twigg/sdk";
import type { UIMessage } from "ai";
import { replyId } from "./ids.js";

type Part = UIMessage["parts"][number];
type ToolPart = Extract<Part, { toolCallId: string }>;

export interface LoadUIMessagesOptions {
  /**
   * Only return the chat if it belongs to this namespace or one below it; otherwise behave as if
   * it does not exist. Use it whenever the chat id comes from a URL or the browser, so one user
   * cannot read another's chat by guessing its id.
   */
  namespace?: string;
  /**
   * `"full"` (default) returns attachments as data URLs, so images survive a reload. `"none"`
   * leaves them out, for long chats where the bytes are not worth the transfer.
   */
  media?: "full" | "none";
  /**
   * Metadata for each message, rebuilt from history: what you attached while streaming (such as
   * a timestamp) is not stored, so return it here. `createdAt` is when the message's first part
   * was stored (ISO 8601). Return undefined for none.
   */
  messageMetadata?: (message: { role: "user" | "assistant"; createdAt: string }) => unknown;
  /**
   * The chat's tools, as the route runs them. With them, calls the server ran are marked
   * `providerExecuted` (as they streamed), and a call still waiting for approval comes back as
   * an approval request, so the Approve and Deny buttons survive a reload.
   */
  tools?: AnyTool[];
}

/**
 * A chat's history as `UIMessage[]`, for `useChat({ messages })`. `id` is your own chat id, as
 * `readChatRequest` uses it. Returns `[]` for a chat that does not exist yet.
 */
export async function loadUIMessages(
  twigg: Twigg,
  id: string,
  options: LoadUIMessagesOptions = {},
): Promise<UIMessage[]> {
  try {
    if (options.namespace !== undefined) {
      const chat = await twigg.chats.getByExternalId(id);
      if (!inNamespace(chat.namespace, options.namespace)) return [];
    }
    const parts: HistoryPart[] = [];
    const query = {
      after_ordinal: -1,
      include_client_data: true,
      ...(options.media === "none" ? {} : { include: "full" as const }),
    };
    for await (const part of twigg.chats.historyByExternalId(id, query)) parts.push(part);
    const awaitingApproval = await callsAwaitingApproval(parts, options.tools ?? []);
    return toUIMessages(parts, { ...options, awaitingApproval });
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return [];
    throw error;
  }
}

/**
 * @internal The calls open since the last prompt whose tool asks for approval of their
 * arguments, the way the tool loop decided when it paused.
 */
export async function callsAwaitingApproval(history: HistoryPart[], tools: AnyTool[]): Promise<Set<string>> {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const answered = new Set<string>();
  const out = new Set<string>();
  for (let i = history.length - 1; i >= 0; i--) {
    const p = history[i]!.part;
    if (p.type === "prompt") break;
    if (p.type === "tool_result") answered.add(p.tool_use_id);
    if (p.type !== "tool_call" || answered.has(p.tool_use_id)) continue;
    const tool = byName.get(p.tool_name);
    if (!tool?.run || !tool.needsApproval) continue;
    const input = parseJson(p.arguments);
    const parsed = await tool.parse(input);
    if (!parsed.ok) continue;
    const call = { id: p.tool_use_id, name: p.tool_name, input, rawInput: p.arguments };
    const context = { call, chatId: "", runId: "", signal: undefined };
    const asks = await Promise.resolve(tool.needsApproval(parsed.value, context)).catch(() => true);
    if (asks) out.add(p.tool_use_id);
  }
  return out;
}

/** Whether `ns` is `namespace` or below it. */
export function inNamespace(ns: string | null | undefined, namespace: string): boolean {
  const own = ns ?? "";
  return own === namespace || own.startsWith(`${namespace}/`);
}

/**
 * Twigg history parts, oldest first, as UIMessages. Each prompt becomes a user message, keeping
 * the id it was sent with (`client_data.messageId`) or else its Twigg part id. Everything the
 * model did until the next prompt (text, reasoning, tool calls and results) becomes one
 * assistant message with id `replyId(userMessageId)`, as `toUIMessageStreamResponse` streamed it.
 * Tool calls are merged with their results; a call a later prompt closed without a result shows
 * as an error. Calls still open at the end are left as `input-available`.
 */
export function toUIMessages(
  history: HistoryPart[],
  options: Pick<LoadUIMessagesOptions, "messageMetadata" | "tools"> & {
    /** Open calls to show as approval requests (`loadUIMessages` works these out). */
    awaitingApproval?: ReadonlySet<string>;
  } = {},
): UIMessage[] {
  const tools = new Map((options.tools ?? []).map((t) => [t.name, t]));
  const onServer = (name: string) => Boolean(tools.get(name)?.run && !tools.get(name)?.needsApproval);
  const withMetadata = (message: UIMessage, createdAt: string): UIMessage => {
    const role = message.role as "user" | "assistant";
    const metadata = options.messageMetadata?.({ role, createdAt });
    return metadata === undefined ? message : { ...message, metadata };
  };
  const messages: UIMessage[] = [];
  let assistant: UIMessage | undefined;
  let lastUserId: string | undefined;
  const calls = new Map<string, ToolPart>();
  const open = new Set<string>();

  let current: HistoryPart | undefined;
  const assistantMessage = (partId: string) => {
    if (!assistant) {
      assistant = withMetadata(
        { id: lastUserId ? replyId(lastUserId) : partId, role: "assistant", parts: [{ type: "step-start" }] },
        current?.created_at ?? "",
      );
      messages.push(assistant);
    }
    return assistant;
  };

  for (const h of history) {
    current = h;
    const p = h.part;
    switch (p.type) {
      case "prompt": {
        // A new prompt closes the calls the model left open.
        for (const id of open) {
          const call = calls.get(id) as Record<string, unknown> | undefined;
          if (call) {
            call.state = "output-error";
            call.errorText = "No result: the conversation moved on.";
          }
        }
        open.clear();
        assistant = undefined;
        const clientId = (h.client_data as { messageId?: string } | null | undefined)?.messageId;
        lastUserId = clientId ?? h.id;
        const parts: Part[] = [];
        for (const m of h.media ?? []) {
          const data = (m as { data_base64?: string | null }).data_base64;
          if (data)
            parts.push({
              type: "file",
              mediaType: m.mime,
              url: `data:${m.mime};base64,${data}`,
              ...(m.filename ? { filename: m.filename } : {}),
            });
        }
        if (p.text) parts.push({ type: "text", text: p.text });
        messages.push(withMetadata({ id: lastUserId, role: "user", parts }, h.created_at));
        break;
      }
      case "message":
        if (p.text) assistantMessage(h.id).parts.push({ type: "text", text: p.text, state: "done" });
        if (p.refusal)
          assistantMessage(h.id).parts.push({ type: "text", text: p.refusal, state: "done" });
        break;
      case "reasoning":
        if (p.text)
          assistantMessage(h.id).parts.push({ type: "reasoning", text: p.text, state: "done" });
        break;
      case "tool_call": {
        const part = {
          type: `tool-${p.tool_name}`,
          toolCallId: p.tool_use_id,
          state: "input-available",
          input: parseJson(p.arguments),
          ...(onServer(p.tool_name) ? { providerExecuted: true } : {}),
        } as ToolPart;
        calls.set(p.tool_use_id, part);
        open.add(p.tool_use_id);
        assistantMessage(h.id).parts.push(part);
        break;
      }
      case "tool_result": {
        const call = calls.get(p.tool_use_id) as Record<string, unknown> | undefined;
        open.delete(p.tool_use_id);
        if (!call) break;
        const denial = p.is_error ? DENIED.exec(p.text) : null;
        if (denial) {
          // A call the user denied (as @twigg/sdk words the result): show it the way useChat
          // showed it before the reload.
          call.state = "output-denied";
          call.approval = { id: p.tool_use_id, approved: false, ...(denial[1] ? { reason: denial[1] } : {}) };
        } else if (p.is_error) {
          call.state = "output-error";
          call.errorText = p.text;
        } else {
          call.state = "output-available";
          call.output = parseJson(p.text);
        }
        // A tool with `run` ran here, on the server, as it streamed.
        if (!denial && tools.get(p.tool_name)?.run) call.providerExecuted = true;
        // A tool result means the model's next text belongs to a new step.
        const msg = assistantMessage(h.id);
        if (msg.parts.at(-1)?.type !== "step-start") msg.parts.push({ type: "step-start" });
        break;
      }
    }
  }
  // Calls still open at the end that wait for a person's decision.
  for (const id of open) {
    if (!options.awaitingApproval?.has(id)) continue;
    const call = calls.get(id) as Record<string, unknown> | undefined;
    if (call) {
      call.state = "approval-requested";
      call.approval = { id };
    }
  }
  // Drop trailing step-starts that no content followed.
  for (const m of messages)
    while (m.parts.length > 1 && m.parts.at(-1)?.type === "step-start") m.parts.pop();
  return messages;
}

export interface ChatListItem {
  /** Your id for the chat (its external id), or Twigg's id for a chat that has none. */
  id: string;
  /** Twigg's id. */
  twiggChatId: string;
  /** False for a chat created without an external id: route to it by `twiggChatId`. */
  hasOwnId: boolean;
  title: string | null;
  updatedAt: string;
}

/** The chats in a namespace (and below it), newest first, for a sidebar or history page. */
export async function listChats(
  twigg: Twigg,
  options: { namespace?: string; limit?: number } = {},
): Promise<ChatListItem[]> {
  const limit = options.limit ?? 50;
  const out: ChatListItem[] = [];
  const query = options.namespace ? { namespace: options.namespace } : {};
  for await (const c of twigg.chats.list(query)) {
    out.push({
      id: c.external_id ?? c.id,
      twiggChatId: c.id,
      hasOwnId: c.external_id != null,
      title: c.title ?? null,
      updatedAt: c.updated_at,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * A Twigg namespace from parts such as `("users", user.id)`, one segment per part. Namespaces
 * allow lowercase letters, digits, `_` and `-` in segments of up to 64 characters. A part that
 * already fits is used as is; any other part is escaped (`_` becomes `__`, other characters
 * `_xxxx`, their UTF-16 code in hex), so two different ids never share a segment and a part
 * can never reach a parent or sibling namespace. An empty part, or one too long once escaped,
 * throws: hash such ids first.
 */
export function namespace(...parts: string[]): string {
  if (parts.length === 0) throw new TypeError("namespace() needs at least one part");
  return parts.map(segment).join("/");
}

function segment(part: string): string {
  if (typeof part !== "string" || part.length === 0)
    throw new TypeError("namespace(): a part is empty. Check the id you passed, such as a user id.");
  const escaped = /^[a-z0-9-]+$/.test(part)
    ? part
    : [...part]
        .map((ch) => {
          if (/[a-z0-9-]/.test(ch)) return ch;
          if (ch === "_") return "__";
          return [...ch].map((c) => `_${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
        })
        .join("");
  if (escaped.length > 64)
    throw new TypeError(
      `namespace(): "${part.slice(0, 20)}..." is too long for a segment once escaped. Hash it first (such as SHA-256, hex).`,
    );
  return escaped;
}

/** The result @twigg/sdk sends for a denied call, with the reason when one was given. */
const DENIED = /^The user denied this tool call(?:: (.*)|\.)$/s;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
