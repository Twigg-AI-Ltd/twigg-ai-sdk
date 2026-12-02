import type { ImportPart, ImportResult, OpenChatRequest, Twigg } from "@twigg/sdk";
import type { UIMessage } from "ai";

/** Twigg imports at most this many parts, into an empty chat, in one request. */
export const IMPORT_LIMIT = 500;

/**
 * Turn AI SDK `UIMessage`s, such as rows from your own messages table, into Twigg import parts.
 * User text becomes prompts, assistant text becomes messages, and tool parts become a call plus
 * its result (an error result for `output-error`, none for a call that never finished). Reasoning,
 * files, sources and data parts are not imported.
 */
export function toImportParts(messages: UIMessage[]): ImportPart[] {
  const parts: ImportPart[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    for (const part of message.parts) {
      if (part.type === "text") {
        if (!part.text) continue;
        parts.push(
          message.role === "user"
            ? { type: "prompt", text: part.text }
            : { type: "message", text: part.text },
        );
        continue;
      }
      if (message.role !== "assistant" || !("toolCallId" in part)) continue;
      const name = part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length);
      const input = (part as { input?: unknown }).input;
      parts.push({
        type: "tool_call",
        tool_use_id: part.toolCallId,
        name,
        arguments: (input && typeof input === "object" ? input : {}) as Record<string, unknown>,
      });
      if (part.state === "output-available")
        parts.push({
          type: "tool_result",
          tool_use_id: part.toolCallId,
          tool_name: name,
          text: typeof part.output === "string" ? part.output : JSON.stringify(part.output),
        });
      else if (part.state === "output-error" || part.state === "output-denied")
        parts.push({
          type: "tool_result",
          tool_use_id: part.toolCallId,
          tool_name: name,
          text: part.state === "output-error" ? (part.errorText ?? "Error") : "Execution denied",
          is_error: true,
        });
    }
  }
  return parts;
}

/**
 * Store an existing conversation (such as rows from your own messages table) as the history of
 * the chat with this id, so a chat that started in your database carries on in Twigg. Only an
 * empty chat is written to: a chat with history answers `{ skipped: true }` and nothing is
 * stored, so calling it before every request of a migrated chat is safe and cheap.
 *
 * Imported user messages get new ids from Twigg (an import cannot carry your UI ids yet), so
 * `loadUIMessages` returns them under those ids from then on.
 */
export async function importUIMessages(
  twigg: Twigg,
  id: string,
  messages: UIMessage[],
  options: { chat?: OpenChatRequest } = {},
): Promise<ImportResult> {
  const parts = toImportParts(messages);
  if (parts.length > IMPORT_LIMIT)
    throw new Error(
      `Twigg: this conversation has ${parts.length} parts and an import takes at most ${IMPORT_LIMIT}. ` +
        "Import the most recent ones, or start a new chat.",
    );
  return twigg.chats.importByExternalId(id, {
    parts,
    ...(options.chat ? { chat: options.chat } : {}),
  });
}
