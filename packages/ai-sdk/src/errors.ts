// Error text shared by the native route and the provider: Twigg's message plus what to do next.
import { TwiggError } from "@twigg/sdk";

/** One line for a person: what went wrong and what to do about it. */
export function describeError(error: unknown): string {
  if (error instanceof TwiggError) {
    const next = error.hint ?? nextStep(error.status, error.code);
    return `Twigg: ${error.message}${next ? ` ${next}` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** What to do about an error the API sent without a hint. */
export function nextStep(status: number | undefined, code: string): string | undefined {
  if (code === "external_id_namespace_mismatch")
    return "This chat id already belongs to a chat in another namespace. Use a different id, or the chat's own namespace.";
  if (code === "chat_busy")
    return "Another turn is running on this chat. Wait for it to finish, or stop it, and send again.";
  if (status === undefined) return "Could not reach Twigg. Check the network and try again.";
  if (status === 401) return "Check TWIGG_API_KEY (or the apiKey passed to createTwigg).";
  if (status === 402) return "The organisation's balance is too low. Add credit at twigg.ai, then try again.";
  if (status === 403) return "This API key is not allowed to do that. Check its permissions at twigg.ai.";
  if (status === 409) return "The chat changed under this request. Reload it and try again.";
  if (status === 413) return "The request is too large. Send smaller or fewer attachments.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status >= 500) return "Twigg or the model provider failed. Try again shortly, or pick another model.";
  return undefined;
}
