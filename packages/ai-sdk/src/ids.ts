// Ids shared by the native route and the provider. Web Crypto only, so edge-safe.

/**
 * The id of the assistant message answering the user message `messageId`. A streamed answer and
 * the same answer read back by `loadUIMessages` share it, so anything keyed by message id
 * (votes, feedback) survives a reload.
 */
export const replyId = (messageId: string) => `${messageId}-reply`;

/**
 * A Twigg idempotency key for a message in a chat. Keys are scoped to the organisation, so the
 * chat (with its namespace) is part of the key, hashed with SHA-256 so that ids a browser chose
 * cannot be crafted to match another chat's key. Keys allow letters, digits and `-._~`, at most
 * 128 characters. `step` distinguishes the turns of one tool loop.
 */
export async function idempotencyKey(chat: string, messageId: string, step?: number): Promise<string> {
  const id = messageId.replace(/[^A-Za-z0-9._~-]/g, "_").slice(0, 80);
  const hash = (await sha256(`${chat}\n${messageId}`)).slice(0, 32);
  return `${id}${step === undefined ? "" : `-${step}`}.${hash}`;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
