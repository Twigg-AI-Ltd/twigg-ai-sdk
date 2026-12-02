// readChatRequest: turn what useChat posts into a Twigg tool-loop request. Edge-safe.
import {
  type AnyTool,
  media,
  type SubmittedMedia,
  type SubmittedPart,
  type ToolApproval,
  type Twigg,
  TwiggError,
} from "@twigg/sdk";
import type { UIMessage } from "ai";
import { idempotencyKey, replyId } from "./ids.js";
import { liveRun } from "./resume.js";

/** A request the route should refuse, with the HTTP status to refuse it with. */
export class ChatRequestError extends Error {
  override name = "ChatRequestError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }

  /** This error as a response for the route to return. */
  toResponse(): Response {
    return new Response(this.message, { status: this.status });
  }
}

export interface ReadChatRequestOptions {
  /**
   * The namespace this user's chats live in, such as `namespace("users", user.id)`. A chat id
   * from outside it is treated as not existing, so nobody can reach another user's chat by
   * sending its id. New chats are created in it.
   */
  namespace: string;
  /**
   * The tools the route runs the turn with (`@twigg/sdk` `tool()`s). They go into `request`, and
   * they decide what a browser may answer: outputs only for client-side tools (no `run`), and
   * approvals only for tools that can run here.
   */
  tools?: AnyTool[];
  /**
   * How long a new message, regenerate or edit waits for a turn still running on the chat (one
   * a reload cut off, or a double submit) before it is refused with 409. Milliseconds; default
   * 30 000. 0 refuses at once.
   */
  waitForRunning?: number;
}

export interface TwiggChatRequest {
  /** Your chat id: useChat's `id`, used as the Twigg chat's external id. */
  id: string;
  /**
   * The tool-loop request for this turn, with your `tools` and the chat's `namespace`: spread it
   * into `runToolsByExternalId` next to your `model` and `system`.
   */
  request: {
    input: SubmittedPart[];
    chat: { namespace: string };
    tools?: AnyTool[];
    trigger?: "regenerate" | "edit";
    message_id?: string;
    approvals?: ToolApproval[];
    idempotencyKey?: string;
  };
  /** The assistant message the answer streams into. `toUIMessageStreamResponse({ chat })` uses it. */
  replyId: string;
  /**
   * What the request does: a new message, a regenerate, an edit, or a turn continued after tool
   * approvals or client-side tool results.
   */
  kind: "message" | "regenerate" | "edit" | "continue";
  /** The message the browser sent, for titles, metadata or logging. */
  message: UIMessage;
  /** The tools passed in, for the stream to tell server-run tools from the browser's. */
  tools: AnyTool[];
}

/**
 * Read a request from useChat (sent with `twiggRequest`) and work out the Twigg turn it asks for.
 *
 * - The chat must be in `namespace` (or not exist yet); otherwise 404, as for a chat that does
 *   not exist.
 * - A user message becomes a prompt (text and attachments, which must be data URLs, as useChat
 *   makes them), stored with the message's id so `loadUIMessages` returns the same id.
 * - Regenerate and edit reach the latest turn only; an older message is refused with 409. A
 *   "retry" of a message that never reached Twigg sends it as new.
 * - An assistant message is a continuation: approval responses are accepted for pending calls of
 *   tools that run here, outputs for pending calls of client-side tools; tool names come from
 *   the stored calls. Anything else in the message is ignored.
 *
 * Throws `ChatRequestError` (with `status` and `toResponse()`) for a request to refuse.
 */
export async function readChatRequest(
  req: Request,
  twigg: Twigg,
  options: ReadChatRequestOptions,
): Promise<TwiggChatRequest> {
  if (typeof options?.namespace !== "string" || options.namespace === "")
    throw new TypeError('readChatRequest: pass the user\'s namespace, such as namespace("users", user.id).');
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ChatRequestError("The body is not JSON.", 400);
  }
  const { id, message, trigger, messageId } = (body ?? {}) as {
    id?: unknown;
    message?: unknown;
    trigger?: unknown;
    messageId?: unknown;
  };
  if (typeof id !== "string" || !validChatId(id))
    throw new ChatRequestError(
      "`id` must be a chat id: printable ASCII without spaces or % / \\ ? #, not starting with a dot.",
      400,
    );
  if (!isMessage(message))
    throw new ChatRequestError(
      "`message` must be the latest UI message. Send it with `prepareSendMessagesRequest: twiggRequest`.",
      400,
    );
  if (messageId !== undefined && messageId !== null && typeof messageId !== "string")
    throw new ChatRequestError("`messageId` must be a string.", 400);
  if (trigger !== undefined && trigger !== "submit-message" && trigger !== "regenerate-message")
    throw new ChatRequestError("`trigger` must be submit-message or regenerate-message.", 400);

  // Before anything else reads the chat: is it this user's?
  await checkNamespace(twigg, id, options.namespace);

  const tools = options.tools ?? [];
  const chat = twigg.chatByExternalId(id);
  const base = { id, message, tools };
  const request = { chat: { namespace: options.namespace }, ...(tools.length ? { tools } : {}) };

  if (message.role === "user") {
    const input = [promptPart(message)];
    // A turn the browser lost track of may still be running: let it finish rather than refuse.
    await waitForIdle(twigg, id, options.waitForRunning ?? 30_000);
    const newMessage = async (): Promise<TwiggChatRequest> => ({
      ...base,
      kind: "message",
      replyId: replyId(message.id),
      request: {
        ...request,
        input,
        idempotencyKey: await idempotencyKey(`${options.namespace}\nx:${id}`, message.id),
      },
    });
    if (trigger !== "regenerate-message" && !messageId) return newMessage();

    const prompt = await chat.lastPrompt();
    const stored = prompt ? storedId(prompt) : undefined;
    if (trigger === "regenerate-message") {
      // useChat's retry after a failed send regenerates a message Twigg never stored: it is new.
      if (!prompt || stored !== message.id) return newMessage();
      if (messageId && messageId !== stored && messageId !== replyId(stored)) throw stale();
      return {
        ...base,
        kind: "regenerate",
        replyId: replyId(stored),
        request: { ...request, input: [], trigger: "regenerate", message_id: prompt.id },
      };
    }
    // sendMessage({ text, messageId }) replaces that message: an edit.
    if (messageId !== message.id) throw new ChatRequestError("An edit must resend the edited message.", 400);
    if (!prompt || stored !== messageId) throw stale();
    return {
      ...base,
      kind: "edit",
      replyId: replyId(message.id),
      request: { ...request, input, trigger: "edit", message_id: prompt.id },
    };
  }

  if (message.role === "assistant") {
    if (trigger === "regenerate-message")
      throw new ChatRequestError("A regenerate sends the user message it answers.", 400);
    const pending = new Map((await chat.pendingToolCalls()).map((call) => [call.id, call]));
    const byName = new Map(tools.map((t) => [t.name, t]));
    const input: SubmittedPart[] = [];
    const approvals: ToolApproval[] = [];
    for (const part of message.parts as unknown[]) {
      if (!part || typeof part !== "object") continue;
      const p = part as {
        toolCallId?: unknown;
        state?: unknown;
        output?: unknown;
        errorText?: unknown;
        approval?: { approved?: unknown; reason?: unknown };
      };
      const call = typeof p.toolCallId === "string" ? pending.get(p.toolCallId) : undefined;
      if (!call) continue; // not something the chat is waiting on
      const tool = byName.get(call.name);
      const clientSide = tool !== undefined && !tool.run;
      const result = { type: "tool_result" as const, tool_use_id: call.id, tool_name: call.name };
      if (p.state === "approval-responded" || p.state === "output-denied") {
        if (p.state === "approval-responded" && typeof p.approval?.approved !== "boolean")
          throw new ChatRequestError("An approval response needs `approval.approved`, true or false.", 400);
        const approved = p.state === "approval-responded" && p.approval?.approved === true;
        // Approving runs the tool here, so only a tool that can run here may be approved.
        if (approved && !tool?.run) continue;
        const reason = p.approval?.reason;
        approvals.push({
          toolUseId: call.id,
          approved,
          ...(typeof reason === "string" && reason ? { reason } : {}),
        });
      } else if (p.state === "output-available" && clientSide) {
        const text = typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? null);
        input.push({ ...result, text, is_error: false });
      } else if (p.state === "output-error" && clientSide) {
        input.push({ ...result, text: typeof p.errorText === "string" ? p.errorText : "Error", is_error: true });
      }
    }
    if (input.length === 0 && approvals.length === 0)
      throw new ChatRequestError(
        "Nothing to continue: this message answers none of the tool calls the chat is waiting on. Reload the chat.",
        409,
      );
    return {
      ...base,
      kind: "continue",
      replyId: message.id,
      // `approvals` (even empty) makes the loop answer every pending call before the next turn.
      request: { ...request, input, approvals },
    };
  }

  throw new ChatRequestError("Only user messages and tool answers can be sent.", 400);
}

/** 404 unless the chat is in `namespace`; a chat that does not exist yet is fine. */
async function checkNamespace(twigg: Twigg, id: string, namespace: string): Promise<void> {
  let chatNamespace: string | null | undefined;
  try {
    chatNamespace = (await twigg.chats.getByExternalId(id)).namespace;
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return;
    throw error;
  }
  // Writes need the exact namespace; the API refuses any other.
  if ((chatNamespace ?? "") !== namespace) throw new ChatRequestError("No such chat.", 404);
}

async function waitForIdle(twigg: Twigg, id: string, timeout: number): Promise<void> {
  const deadline = Date.now() + timeout;
  while (await liveRun(twigg, id)) {
    if (Date.now() >= deadline)
      throw new ChatRequestError(
        "Another turn is still running on this chat. Wait for it to finish, or stop it, and send again.",
        409,
      );
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
  }
}

function stale(): ChatRequestError {
  return new ChatRequestError(
    "Only the latest message can be regenerated or edited, and this one is not it. Reload the chat.",
    409,
  );
}

/** The UI id a stored prompt was sent with, or its Twigg id. */
function storedId(prompt: { id: string; client_data?: unknown }): string {
  return (prompt.client_data as { messageId?: string } | null | undefined)?.messageId ?? prompt.id;
}

/** A user UI message as a Twigg prompt part. */
function promptPart(message: UIMessage): SubmittedPart {
  const texts: string[] = [];
  const files: SubmittedMedia[] = [];
  for (const part of message.parts as unknown[]) {
    if (!part || typeof part !== "object") throw new ChatRequestError("A message part is not an object.", 400);
    const p = part as { type?: unknown; text?: unknown; url?: unknown; filename?: unknown };
    if (p.type === "text") {
      if (typeof p.text !== "string") throw new ChatRequestError("A text part needs `text`.", 400);
      texts.push(p.text);
    } else if (p.type === "file") {
      if (typeof p.url !== "string" || !p.url.startsWith("data:"))
        throw new ChatRequestError("Send attachments as data URLs (useChat does this for uploaded files).", 400);
      try {
        files.push(media.fromDataUrl(p.url, typeof p.filename === "string" ? p.filename : undefined));
      } catch {
        throw new ChatRequestError("An attachment is not a valid data URL.", 400);
      }
    }
  }
  const text = texts.join("\n");
  if (!text && files.length === 0) throw new ChatRequestError("The message is empty.", 400);
  return {
    type: "prompt",
    ...(text ? { text } : {}),
    ...(files.length ? { media: files } : {}),
    client_data: { messageId: message.id },
  };
}

function isMessage(value: unknown): value is UIMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as { id?: unknown; role?: unknown; parts?: unknown };
  return (
    typeof m.id === "string" &&
    m.id.length > 0 &&
    m.id.length <= 200 &&
    typeof m.role === "string" &&
    Array.isArray(m.parts)
  );
}

/** Twigg's external id rules: printable ASCII, no space, % / \ ? #, no leading dot. */
function validChatId(id: string): boolean {
  return /^[\x21-\x7e]{1,256}$/.test(id) && !/[%/\\?#]/.test(id) && !id.startsWith(".");
}
