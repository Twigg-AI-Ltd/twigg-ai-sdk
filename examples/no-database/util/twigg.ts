// Replaces util/chat-store.ts: there is no store. Twigg keeps every chat.
import { namespace } from '@twigg/ai-sdk';
import { Twigg } from '@twigg/sdk';
import { cookies } from 'next/headers';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Reads TWIGG_API_KEY from the environment.
export const twigg = new Twigg();

/**
 * This visitor's namespace: their chats are created, listed and read only inside it, so nobody
 * can open someone else's chat by guessing its URL. A real app would use its signed-in user.
 */
export async function visitorNamespace(): Promise<string> {
  const uid = (await cookies()).get('uid')?.value;
  // The browser sends the cookie, so check it is one proxy.ts issued.
  if (!uid || !UUID.test(uid)) throw new Error('no valid uid cookie; proxy.ts sets it');
  return namespace(process.env.TWIGG_NAMESPACE ?? 'no-database-demo', uid);
}
