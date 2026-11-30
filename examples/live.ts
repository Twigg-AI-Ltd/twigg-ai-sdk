// Live check against the Twigg API. Needs TWIGG_API_KEY (see .env).
//   npx tsx --env-file=.env examples/live.ts
//
// 1. Memory without a database: turn 2 sends only the new message, on a different model.
// 2. A server-side tool loop: streamText runs the tool, the provider sends only the result.
// 3. loadChat: the chat read back as UIMessages, what useChat would show after a refresh.
import { generateText, isStepCount, streamText, tool } from "ai";
import { z } from "zod";
import { createTwigg, loadChat } from "../src/index.js";

// Log exactly what goes to Twigg on each turn.
const wire: unknown[] = [];
const twigg = createTwigg({
  fetch: (url, init) => {
    if (String(url).endsWith("/responses")) wire.push(JSON.parse(String(init?.body)).input);
    return fetch(url, init);
  },
});
const lastSent = () => JSON.stringify(wire.at(-1)).slice(0, 200);

const A = process.env.MODEL_A ?? "gemini-3.1-flash-lite";
const B = process.env.MODEL_B ?? "gpt-6-luna";
const externalId = `ai-sdk-demo-${Date.now()}`;
const chat = { namespace: "ai-sdk-demo", title: "AI SDK demo" };

console.log(`chat external id: ${externalId}\n`);

// 1 ------------------------------------------------------------------------------------------
const t1 = await generateText({
  model: twigg(A, { externalId, chat }),
  prompt: "Remember this code word for later: pineapple-42. Reply with just 'ok'.",
});
console.log(`[${A}] turn 1:`, t1.text, cost(t1.providerMetadata));

const t2 = await generateText({
  model: twigg(B, { externalId }),
  prompt: "What was the code word I gave you?", // no history sent
});
console.log(`[${B}] turn 2:`, t2.text, cost(t2.providerMetadata));
console.log("  sent:", lastSent());

// 2 ------------------------------------------------------------------------------------------
const weather = tool({
  description: "Current temperature in a city, in Celsius",
  inputSchema: z.object({ city: z.string() }),
  execute: async ({ city }) => ({ city, celsius: city.toLowerCase() === "london" ? 11 : 24 }),
});

const t3 = streamText({
  model: twigg(A, { externalId }),
  prompt: "Is it warmer in London or Lisbon right now? Use the tool for both.",
  tools: { weather },
  stopWhen: isStepCount(5),
});
for await (const delta of t3.textStream) process.stdout.write(delta);
const steps = await t3.steps;
console.log(`\n  steps: ${steps.length}`);
for (const [i, sent] of wire.slice(2).entries()) console.log(`  step ${i + 1} sent: ${JSON.stringify(sent).slice(0, 200)}`);

// 3 ------------------------------------------------------------------------------------------
const messages = await loadChat({ externalId }, { client: twigg.client });
console.log(`\nloadChat: ${messages.length} UIMessages`);
for (const m of messages)
  console.log(
    `  ${m.role.padEnd(9)} ${m.parts
      .map((p) =>
        p.type === "text" ? JSON.stringify(p.text.slice(0, 50)) : "state" in p ? `${p.type}(${p.state})` : p.type,
      )
      .join(" ")}`,
  );

function cost(meta: unknown) {
  const t = (meta as { twigg?: { cost?: string } } | undefined)?.twigg;
  return t?.cost ? `($${t.cost})` : "";
}
