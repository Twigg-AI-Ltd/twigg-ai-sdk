import { loadChat } from "@twigg/ai-sdk";
import { Chat } from "./chat";
import type { ChatMessage } from "@/lib/models";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The whole store: read the chat back from Twigg. A new id simply returns [].
  const messages = (await loadChat({ externalId: id })) as ChatMessage[];
  return <Chat key={id} id={id} initialMessages={messages} />;
}
