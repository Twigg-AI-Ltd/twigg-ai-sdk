// Stopping a chat's turn: the Stop button's server half. Edge-safe.
import { type Twigg, TwiggError } from "@twigg/sdk";
import { inNamespace } from "./history.js";

/**
 * Stop the turn running on the chat with this id, as a Stop button asks. The run ends with what
 * it produced so far, and the stream reading it finishes normally. Returns false when there was
 * nothing to stop, or the chat is not in `namespace`.
 *
 * A turn is not tied to the request that started it, so closing the browser or reloading does
 * not stop it: its answer is stored and shows on the next load. Call this from a route of its
 * own, such as `DELETE /api/chat/[id]/stream`.
 */
export async function stopChat(
  twigg: Twigg,
  id: string,
  options: { namespace: string },
): Promise<boolean> {
  try {
    const chat = await twigg.chats.getByExternalId(id);
    if (!inNamespace(chat.namespace, options.namespace)) return false;
    await twigg.responses.abortByExternalId(id);
    return true;
  } catch (error) {
    // 404: no such chat. 409: nothing running.
    if (error instanceof TwiggError && (error.status === 404 || error.status === 409)) return false;
    throw error;
  }
}
