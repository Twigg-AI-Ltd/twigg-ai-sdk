import { generateId } from 'ai';
import Chat from './chat/[chatId]/chat';

// A fresh chat id per visit. Prerendered, every visitor would share the id generated at build
// time, and Twigg would refuse the second visitor's first message (the id is taken, in another
// visitor's namespace).
export const dynamic = 'force-dynamic';

export default async function ChatPage() {
  return <Chat chatData={{ id: generateId(), messages: [] }} isNewChat />;
}
