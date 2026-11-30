// A job with no UI (a cron, a queue worker) talks to a chat; a page can show it later.
import { twigg } from "@twigg/ai-sdk";
import { generateText } from "ai";

const externalId = `nightly-report-${new Date().toISOString().slice(0, 10)}`;
const chat = { namespace: "jobs", title: "Nightly report" };

const sales = [120, 95, 143, 88, 160];
await generateText({
  model: twigg("gemini-3.1-flash-lite", { externalId, chat }),
  prompt: `Yesterday's hourly sales: ${sales.join(", ")}. Summarise the trend in one sentence.`,
});
await generateText({
  model: twigg("gemini-3.1-flash-lite", { externalId, chat }),
  prompt: "Which hour should we staff up? One sentence.",
});

// Later, anywhere (a dashboard page, another job): the whole conversation, as UIMessages.
for (const m of await twigg.loadChat(externalId, { namespace: "jobs" }))
  console.log(m.role.padEnd(9), m.parts.map((p) => (p.type === "text" ? p.text : "")).join(""));
