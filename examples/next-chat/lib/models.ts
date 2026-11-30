import type { UIDataTypes, UIMessage } from "ai";
import type { ChatTools } from "./server";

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

/** What the server attaches to each assistant message: who answered and what it cost. */
export type ChatMessage = UIMessage<{ model?: string; cost?: number }, UIDataTypes, ChatTools>;
