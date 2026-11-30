import { redirect } from "next/navigation";

// No createChat(): Twigg makes the chat on its first message.
export default function Page() {
  redirect(`/chat/${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`);
}
