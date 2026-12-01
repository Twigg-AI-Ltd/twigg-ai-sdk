"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  applyLine,
  type ChatRequest,
  DEFAULT_MODEL,
  type Message,
  MODELS,
  replyId,
  type StreamLine,
} from "@/lib/messages";

type Image = ChatRequest["images"][number];

export function Chat({ id, initialMessages }: { id: string; initialMessages: Message[] }) {
  const router = useRouter();
  const [messages, setMessages] = useState(initialMessages);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FileList | undefined>();
  const [model, setModel] = useState<string>(DEFAULT_MODEL);
  const [busy, setBusy] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [error, setError] = useState<string>();
  const abortRef = useRef<AbortController>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A block body: newer browsers return a Promise from scrollIntoView, and an effect must
    // not return anything but a cleanup function.
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  async function send(text: string, images: Image[]) {
    const messageId = crypto.randomUUID().replaceAll("-", "");
    const answerId = replyId(messageId);
    const update = (line: StreamLine) =>
      setMessages((ms) => ms.map((m) => (m.id === answerId ? applyLine(m, line) : m)));

    setMessages((ms) => [
      ...ms,
      {
        id: messageId,
        role: "user",
        parts: [
          ...images.map((i) => ({ type: "image" as const, url: `data:${i.mime};base64,${i.data_base64}` })),
          { type: "text" as const, text },
        ],
      },
      { id: answerId, role: "assistant", parts: [], meta: { model } },
    ]);
    setBusy(true);
    setError(undefined);
    abortRef.current = new AbortController();

    try {
      const body: ChatRequest = { id, messageId, model, text, images };
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: abortRef.current.signal,
      });
      if (!res.ok || !res.body) throw new Error(await res.text());

      // Newline-delimited JSON: one StreamLine per line.
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const raw of lines) {
          if (!raw) continue;
          const line = JSON.parse(raw) as StreamLine;
          if (line.type === "error") setError(line.message);
          setCompacting(line.type === "compacting");
          update(line);
        }
      }
      router.refresh(); // update the sidebar title
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message || "Request failed");
    } finally {
      setBusy(false);
      setCompacting(false);
    }
  }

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
              if (part.type === "reasoning")
                return (
                  <details key={i} className="reasoning">
                    <summary>Reasoning</summary>
                    {part.text}
                  </details>
                );
              if (part.type === "image") return <img key={i} src={part.url} alt="" />;
              const input = part.input as { city?: string };
              const output = part.output as { celsius?: number; sky?: string } | undefined;
              return (
                <div key={i} className="tool">
                  {part.name}({input?.city ?? "…"})
                  {output && !part.isError && ` → ${output.celsius}°C, ${output.sky}`}
                  {part.isError && ` → ${String(part.output)}`}
                </div>
              );
            })}
            {m.role === "assistant" && m.meta?.model && (
              <div className="meta">
                {MODELS.find((x) => x.id === m.meta?.model)?.label ?? m.meta.model}
                {m.meta.cost ? ` · $${m.meta.cost.toFixed(5)}` : ""}
              </div>
            )}
          </div>
        ))}
        {compacting && <div className="tool">Summarising earlier messages…</div>}
        {error && <div className="error">{error}</div>}
        <div ref={endRef} />
      </div>

      <form
        className="composer"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!input.trim() || busy) return;
          const images = await Promise.all([...(files ?? [])].map(readImage));
          void send(input, images);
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
          placeholder="Ask anything, or try: is it warmer in Oslo or Rome?"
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
          <button type="button" onClick={() => abortRef.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="submit">Send</button>
        )}
      </form>
    </main>
  );
}

function readImage(file: File): Promise<Image> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ mime: file.type, data_base64: url.slice(url.indexOf(",") + 1), filename: file.name });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
