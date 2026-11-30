import { type ChatRequest, MODELS, parseJson, type StreamLine } from "@/lib/messages";
import { twigg, userNamespace, weather } from "@/lib/server";

export const maxDuration = 60;

export async function POST(req: Request) {
  const { id, messageId, model, text, images } = (await req.json()) as ChatRequest;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response("bad chat id", { status: 400 });
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(messageId)) return new Response("bad message id", { status: 400 });
  if (!MODELS.some((m) => m.id === model)) return new Response("unknown model", { status: 400 });

  const title = text.trim().slice(0, 50);

  // The tool loop: stream a turn, run the tools it asks for, send the results, repeat.
  const runner = twigg.responses.runToolsByExternalId(
    id, // the browser's chat id; the chat is created on its first message
    {
      model,
      system: "You are a helpful assistant. Keep answers short.",
      input: [
        {
          type: "prompt",
          ...(text ? { text } : {}),
          ...(images.length ? { media: images } : {}),
          client_data: { messageId }, // read back on reload, so the message keeps its id
        },
      ],
      tools: [weather],
      maxIterations: 5,
      idempotencyKey: messageId, // a repeated request recovers the first answer
      // Twigg refuses to write to an existing chat from another namespace.
      chat: { namespace: await userNamespace(), ...(title ? { title } : {}) },
    },
    { signal: req.signal, abortRun: true }, // Stop in the browser stops the turn
  );

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: StreamLine) => controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      let cost = 0;
      try {
        for await (const e of runner) {
          if (e.type === "tool_result") {
            send({
              type: "tool",
              id: e.call.id,
              name: e.call.name,
              input: e.call.input,
              output: parseJson(e.result.text ?? ""),
              isError: e.result.is_error ?? false,
            });
          } else if (e.type === "event") {
            const ev = e.event;
            if (ev.event === "delta" && (ev.data.kind === "text" || ev.data.kind === "reasoning"))
              send({ type: ev.data.kind, delta: ev.data.text });
            else if (ev.event === "compacting") send({ type: "compacting" });
            else if (ev.event === "done") cost += Number(ev.data.cost ?? 0);
            else if (ev.event === "recovered") {
              for (const block of ev.data.blocks)
                if (block.type === "text" || block.type === "reasoning")
                  send({ type: block.type, delta: block.text });
              cost += Number(ev.data.cost ?? 0);
            } else if (ev.event === "error") send({ type: "error", message: "The turn failed" });
          }
        }
        send({ type: "done", cost });
      } catch {
        send({ type: "error", message: "The turn failed" });
      }
      controller.close();
    },
  });

  return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
}
