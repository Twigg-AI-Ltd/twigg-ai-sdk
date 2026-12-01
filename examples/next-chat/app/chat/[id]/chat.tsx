"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { type ChatMessage, DEFAULT_MODEL, MODELS } from "@/lib/models";

export function Chat({ id, initialMessages }: { id: string; initialMessages: ChatMessage[] }) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FileList | undefined>();
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [model, setModel] = useState<string>(
    initialMessages.findLast((m) => m.metadata?.model)?.metadata?.model ?? DEFAULT_MODEL,
  );

  // The id of the user message being edited, while the composer holds its new text.
  const [editing, setEditing] = useState<string | undefined>();

  const { messages, sendMessage, regenerate, status, stop, error } = useChat<ChatMessage>({
    id,
    messages: initialMessages,
    transport: new DefaultChatTransport({
      api: "/api/chat",
      // Twigg holds the history, so send only the new message.
      // trigger and messageId tell the route about a regenerate or an edit.
      prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId }) => ({
        body: { id, message: messages.at(-1), model: body?.model, trigger, messageId },
      }),
    }),
    onFinish: () => router.refresh(), // update the sidebar title
  });

  useEffect(() => {
    // A block body: newer browsers return a Promise from scrollIntoView, and an effect must
    // not return anything but a cleanup function.
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);
  const busy = status === "submitted" || status === "streaming";
  // Twigg can rewind only the latest turn, so the actions go on the last messages only.
  const lastUser = messages.findLast((m) => m.role === "user")?.id;
  const lastAssistant = messages.at(-1)?.role === "assistant" ? messages.at(-1)?.id : undefined;

  return (
    <main className="chat">
      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <h2>New chat</h2>
            <p>
              No database here. Every message is stored on Twigg, so reload the page or switch the
              model halfway through and the conversation carries on.
            </p>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.parts.map((part, i) => {
              if (part.type === "text") return <p key={i}>{part.text}</p>;
              if (part.type === "reasoning" && part.text)
                return (
                  <details key={i} className="reasoning">
                    <summary>Reasoning</summary>
                    {part.text}
                  </details>
                );
              if (part.type === "custom" && part.kind === "twigg.compacting")
                return (
                  <div key={i} className="tool">
                    Summarising earlier messages…
                  </div>
                );
              if (part.type === "file" && part.mediaType.startsWith("image/"))
                return <img key={i} src={part.url} alt={part.filename ?? ""} />;
              if (part.type === "tool-weather")
                return (
                  <div key={i} className="tool">
                    weather({part.input?.city ?? "…"})
                    {part.state === "output-available" &&
                      ` → ${part.output.celsius}°C, ${part.output.sky}`}
                    {part.state === "output-error" && ` → ${part.errorText}`}
                  </div>
                );
              return null;
            })}
            {m.role === "assistant" && m.metadata?.model && (
              <div className="meta">
                {MODELS.find((x) => x.id === m.metadata?.model)?.label ?? m.metadata.model}
                {m.metadata.cost ? ` · $${m.metadata.cost.toFixed(5)}` : ""}
              </div>
            )}
            {!busy && m.id === lastAssistant && (
              <button type="button" className="action" onClick={() => regenerate({ body: { model } })}>
                Regenerate
              </button>
            )}
            {!busy && m.id === lastUser && editing !== m.id && (
              <button
                type="button"
                className="action"
                onClick={() => {
                  setEditing(m.id);
                  setInput(m.parts.map((p) => (p.type === "text" ? p.text : "")).join(""));
                }}
              >
                Edit
              </button>
            )}
          </div>
        ))}
        {error && <div className="error">{error.message}</div>}
        <div ref={endRef} />
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (!input.trim() || busy) return;
          // With messageId, useChat replaces that message and drops what came after it.
          sendMessage({ text: input, files, messageId: editing }, { body: { model } });
          setEditing(undefined);
          setInput("");
          setFiles(undefined);
          if (fileRef.current) fileRef.current.value = "";
        }}
      >
        <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <input
          className="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={editing ? "Edit your last message" : "Ask anything, or try: is it warmer in Oslo or Rome?"}
          autoFocus
        />
        <label className="attach" title="Attach an image">
          {files?.length ? `${files.length} file` : "+"}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => setFiles(e.target.files ?? undefined)}
          />
        </label>
        {busy ? (
          <button type="button" onClick={() => stop()}>
            Stop
          </button>
        ) : (
          <button type="submit">Send</button>
        )}
      </form>
    </main>
  );
}
