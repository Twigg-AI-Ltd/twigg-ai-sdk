// The browser half: what useChat sends. No imports, so it adds nothing to a client bundle.

/**
 * A `prepareSendMessagesRequest` for useChat's `DefaultChatTransport`. Twigg holds the history,
 * so it sends only the chat id, the latest message, and what useChat is doing (`trigger`,
 * `messageId`), plus any `body` you pass to `sendMessage`.
 *
 *   useChat({ id, messages, transport: new DefaultChatTransport({ api: "/api/chat", prepareSendMessagesRequest: twiggRequest }) })
 */
export function twiggRequest(options: {
  id: string;
  messages: readonly unknown[];
  trigger: string;
  messageId: string | undefined;
  body?: object | undefined;
}): { body: Record<string, unknown> } {
  const { id, messages, trigger, messageId, body } = options;
  return { body: { ...body, id, message: messages.at(-1), trigger, messageId } };
}

/**
 * A `sendAutomaticallyWhen` for useChat: continue the turn once every tool call in the last step
 * that waits on the browser (an approval, or a client-side tool's output) is answered. Calls the
 * server runs itself (`providerExecuted`) are not waited for, so a step that mixes them with an
 * approval or a client-side tool continues too, which the AI SDK's own
 * `lastAssistantMessageIsComplete...` helpers do not.
 *
 *   useChat({ ..., sendAutomaticallyWhen: twiggSendAutomaticallyWhen })
 */
export function twiggSendAutomaticallyWhen(options: {
  messages: readonly { role: string; parts: readonly unknown[] }[];
}): boolean {
  const message = options.messages.at(-1);
  if (!message || message.role !== "assistant") return false;
  let start = -1;
  message.parts.forEach((part, i) => {
    if ((part as { type?: unknown }).type === "step-start") start = i;
  });
  const waiting = message.parts.slice(start + 1).filter((part) => {
    const p = part as { type?: unknown; toolCallId?: unknown; providerExecuted?: unknown };
    const isTool = typeof p.type === "string" && (p.type.startsWith("tool-") || p.type === "dynamic-tool");
    return isTool && typeof p.toolCallId === "string" && p.providerExecuted !== true;
  }) as { state?: unknown; preliminary?: unknown }[];
  if (waiting.length === 0) return false;
  return waiting.every(
    (p) =>
      (p.state === "output-available" && p.preliminary !== true) ||
      p.state === "output-error" ||
      p.state === "output-denied" ||
      p.state === "approval-responded",
  );
}
