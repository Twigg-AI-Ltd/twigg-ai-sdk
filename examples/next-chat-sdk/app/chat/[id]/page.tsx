import { loadChat, userNamespace } from "@/lib/server";
import { Chat } from "./chat";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The whole store: read the chat back from Twigg. A new id, or someone else's, returns [].
  const messages = await loadChat(id, await userNamespace());
  return <Chat key={id} id={id} initialMessages={messages} />;
}
