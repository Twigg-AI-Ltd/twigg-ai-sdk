// Shared by the server and the browser: the chat's message shape and the stream lines between them.

/** Twigg catalogue names. Switch between them mid-chat: the history stays on Twigg. */
export const MODELS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" },
  { id: "grok-4-7", label: "Grok 4.7" },
] as const;

export const DEFAULT_MODEL = "claude-haiku-5-5";

export type Part =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "image"; url: string }
  | { type: "tool"; id: string; name: string; input: unknown; output?: unknown; isError?: boolean };

export interface Message {
  id: string;
  role: "user" | "assistant";
  parts: Part[];
  meta?: { model?: string; cost?: number };
}

/** What the browser posts to /api/chat. */
export interface ChatRequest {
  id: string;
  messageId: string;
  model: string;
  text: string;
  images: Array<{ mime: string; data_base64: string; filename?: string }>;
}

/** One line of the newline-delimited JSON the route streams back. */
export type StreamLine =
  | { type: "text" | "reasoning"; delta: string }
  | { type: "tool"; id: string; name: string; input: unknown; output: unknown; isError: boolean }
  | { type: "compacting" }
  | { type: "done"; cost: number }
  | { type: "error"; message: string };

/** The id of the answer to user message `id`, the same while streaming and after a reload. */
export const replyId = (id: string) => `${id}-reply`;

/** Apply one stream line to the assistant message being built. */
export function applyLine(message: Message, line: StreamLine): Message {
  const parts = [...message.parts];
  const last = parts.at(-1);
  switch (line.type) {
    case "text":
    case "reasoning":
      if (last?.type === line.type) parts[parts.length - 1] = { ...last, text: last.text + line.delta };
      else parts.push({ type: line.type, text: line.delta });
      return { ...message, parts };
    case "tool":
      parts.push({ type: "tool", id: line.id, name: line.name, input: line.input, output: line.output, isError: line.isError });
      return { ...message, parts };
    case "done":
      return { ...message, meta: { ...message.meta, cost: line.cost } };
    default:
      return message;
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
