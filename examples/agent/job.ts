// A background job (a cron, a queue worker) running an AI SDK ToolLoopAgent on Twigg:
// no database, the model switches mid-run, a refund waits for a human's yes, and afterwards
// the whole run reads back as UIMessages, as a dashboard page would show it.
import { loadUIMessages } from "@twigg/ai-sdk";
import { twigg } from "@twigg/ai-sdk/provider";
import { type ModelMessage, ToolLoopAgent, type ToolApprovalResponse, tool } from "ai";
import { z } from "zod";

// Your own id for this run: Twigg creates the chat on its first turn.
const chatId = `refund-job-${Date.now()}`;
const chat = { namespace: "jobs", title: "Refund job" };
const orders = new Map([["A-17", { item: "kettle", status: "shipped" }]]);

const tools = {
  lookupOrder: tool({
    description: "Find an order by id",
    inputSchema: z.object({ id: z.string() }),
    execute: async ({ id }) => orders.get(id) ?? "no such order",
  }),
  refund: tool({
    description: "Refund an order",
    inputSchema: z.object({ id: z.string(), reason: z.string() }),
    execute: async ({ id }) => `refunded ${id}`,
  }),
  notify: tool({
    description: "Email the customer",
    inputSchema: z.object({ message: z.string() }),
    execute: async () => "sent",
  }),
};

// The same agent on any model: Twigg carries the conversation from one to the next.
const agent = (model: string) =>
  new ToolLoopAgent({
    model: twigg(model, { chatId, chat }),
    instructions: "You are a support agent. Use the tools.",
    tools,
    toolApproval: { refund: "user-approval" }, // money moves only with a human's yes
  });

// Step 1 on Claude: looks the order up, then asks to refund.
const messages: ModelMessage[] = [
  { role: "user", content: "Order A-17 arrived broken. Please refund it and let me know." },
];
const first = await agent("claude-haiku-5-5").generate({ messages });
messages.push(...first.responseMessages);
console.log("step 1 tools:", first.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)));

// The refund waits. A person approves it (here, at once), and the job carries on on GPT.
// The whole `messages` array goes back to the agent, as with any provider; Twigg takes only
// what is new from it.
const approvals: ToolApprovalResponse[] = first.content
  .filter((p) => p.type === "tool-approval-request")
  .map((p) => ({ type: "tool-approval-response", approvalId: p.approvalId, approved: true }));
console.log(`approval requests: ${approvals.length}`);
messages.push({ role: "tool", content: approvals });

const second = await agent("gpt-6-luna").generate({ messages });
console.log("step 2 tools:", second.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)));
console.log("answer:", second.text);
const cost = [first, second]
  .flatMap((r) => r.steps)
  .reduce((sum, s) => sum + Number(s.providerMetadata?.twigg?.cost ?? 0), 0);
console.log(`cost: $${cost.toFixed(5)}`);

// Later, anywhere (a dashboard page, another job): the run as UIMessages, no store of your own.
console.log("\nread back:");
for (const m of await loadUIMessages(twigg.client, chatId, { namespace: "jobs" }))
  console.log(
    `  ${m.role.padEnd(9)}`,
    m.parts
      .map((p) =>
        p.type === "text" ? JSON.stringify(p.text.slice(0, 60)) : "state" in p ? `${p.type}(${p.state})` : "",
      )
      .filter(Boolean)
      .join(" "),
  );
