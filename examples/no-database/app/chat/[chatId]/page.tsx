import type { MyUIMessage } from '@/util/chat-schema';
import {
  dropRunningAnswer,
  isChatRunning,
  listChats,
  loadUIMessages,
} from '@twigg/ai-sdk';
import { twigg, visitorNamespace } from '@util/twigg';
import Link from 'next/link';
import Chat from './chat';

export default async function Page(props: {
  params: Promise<{ chatId: string }>;
}) {
  const { chatId } = await props.params; // get the chat ID from the URL
  const namespace = await visitorNamespace();

  // load the chat from Twigg (a new id, or someone else's, loads as empty)
  // a turn still running (say, a reload cut it off) is resumed; its answer streams in whole.
  // Checked before loading, so a turn that ends in between is not lost.
  const resume = await isChatRunning(twigg, chatId, { namespace });
  let messages = (await loadUIMessages(twigg, chatId, {
    namespace,
    messageMetadata: ({ createdAt }) => ({ createdAt: Date.parse(createdAt) }),
  })) as MyUIMessage[];
  if (resume) messages = dropRunningAnswer(messages);

  // the 5 most recent chats
  const recentChats = await listChats(twigg, { namespace, limit: 5 });

  return (
    <div>
      {recentChats.length > 0 && (
        <nav className="p-4 text-sm">
          <div className="mb-1 font-semibold">Recent chats</div>
          <ul>
            {recentChats.map(chat => (
              <li key={chat.id}>
                <Link
                  href={`/chat/${chat.id}`}
                  className={chat.id === chatId ? 'font-semibold' : 'text-gray-600 hover:underline'}
                >
                  {chat.title ?? 'New chat'}
                </Link>
              </li>
            ))}
          </ul>
          <Link href="/" className="text-blue-600 hover:underline">
            + New chat
          </Link>
        </nav>
      )}
      <Chat chatData={{ id: chatId, messages }} resume={resume} />
    </div>
  );
}
