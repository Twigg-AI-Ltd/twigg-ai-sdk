// Offline check: streamText over recorded Twigg streams, with a fake fetch.
import { readFileSync } from "node:fs";
import { streamText, generateText, tool, jsonSchema } from "ai";
import { createTwigg } from "../src/index.js";

const sent: unknown[] = [];
function fakeFetch(fixture: string): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
    const body = readFileSync(new URL(`./${fixture}.sse`, import.meta.url));
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

for (const fixture of ["text-only", "reasoning-claude", "text-and-tool-gemini", "tool-call-args"]) {
  sent.length = 0;
  const twigg = createTwigg({ apiKey: "test", fetch: fakeFetch(fixture), maxRetries: 0 });
  const result = streamText({
    model: twigg("claude-sonnet-5", { externalId: "chat-1" }),
    system: "Be brief.",
    messages: [
      { role: "user", content: "old question" },
      { role: "assistant", content: "old answer" },
      { role: "user", content: "new question" },
    ],
    tools: { write_file: tool({ inputSchema: jsonSchema({ type: "object", properties: { path: { type: "string" }, content: { type: "string" } } }) }) },
  });
  const parts: string[] = [];
  for await (const p of result.fullStream) parts.push(p.type);
  console.log(`\n## ${fixture}`);
  console.log("request:", JSON.stringify(sent[0]));
  console.log("parts:", [...new Set(parts)].join(" "));
  console.log("text:", JSON.stringify(await result.text));
  console.log("toolCalls:", JSON.stringify((await result.toolCalls).map((c) => [c.toolName, c.input])));
  console.log("finish:", await result.finishReason, JSON.stringify(await result.usage));
  console.log("meta:", JSON.stringify((await result.providerMetadata)?.twigg));
}

const twigg = createTwigg({ apiKey: "test", fetch: fakeFetch("text-only"), maxRetries: 0 });
const g = await generateText({ model: twigg("x", { chatId: "c" }), prompt: "hi" });
console.log("\n## generateText", JSON.stringify(g.text), g.finishReason);
