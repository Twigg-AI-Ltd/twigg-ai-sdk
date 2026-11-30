import { twigg } from "@twigg/ai-sdk";
import Link from "next/link";
import type { ReactNode } from "react";
import { NAMESPACE } from "@/lib/server";
import "./globals.css";

export const metadata = { title: "Twigg + AI SDK chat" };
export const dynamic = "force-dynamic";

async function recentChats() {
  const chats: Array<{ id: string; title: string }> = [];
  for await (const c of twigg.client.chats.list({ namespace: NAMESPACE })) {
    if (c.external_id) chats.push({ id: c.external_id, title: c.title ?? "Untitled" });
    if (chats.length >= 30) break;
  }
  return chats;
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const chats = await recentChats();
  return (
    <html lang="en">
      <body>
        <aside className="sidebar">
          <Link href="/" className="new">
            + New chat
          </Link>
          <nav>
            {chats.map((c) => (
              <Link key={c.id} href={`/chat/${c.id}`}>
                {c.title}
              </Link>
            ))}
          </nav>
          <p className="foot">
            History, chat list and costs all come from{" "}
            <a href="https://twigg.ai" target="_blank" rel="noreferrer">
              Twigg
            </a>
            . No database.
          </p>
        </aside>
        {children}
      </body>
    </html>
  );
}
