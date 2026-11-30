import { twigg } from "@twigg/ai-sdk";
import Link from "next/link";
import type { ReactNode } from "react";
import { userNamespace } from "@/lib/server";
import "./globals.css";

export const metadata = { title: "Twigg + AI SDK chat" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const chats = await twigg.listChats({ namespace: await userNamespace(), limit: 30 });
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
                {c.title ?? "Untitled"}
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
