import { twigg } from "@twigg/ai-sdk";
import type { ChatMessage } from "@/lib/models";
import { userNamespace } from "@/lib/server";
import { Chat } from "./chat";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The whole store: read the chat back from Twigg. A new id, or someone else's, returns [].
  const messages = (await twigg.loadChat(id, { namespace: await userNamespace() })) as ChatMessage[];
  return <Chat key={id} id={id} initialMessages={messages} />;
}
