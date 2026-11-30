// A ToolLoopAgent with three tools, one needing approval, and a model switch mid-chat.
import { twigg } from "@twigg/ai-sdk";
import { type ModelMessage, ToolLoopAgent, type ToolApprovalResponse, tool } from "ai";
import { z } from "zod";

const externalId = `agent-${Date.now()}`;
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

const agent = (model: string) =>
  new ToolLoopAgent({
    model: twigg(model, { externalId }),
    instructions: "You are a support agent. Use the tools.",
    tools,
    toolApproval: { refund: "user-approval" }, // money moves only with a human's yes
  });

// Turn 1 on Claude: looks the order up, then asks to refund.
const messages: ModelMessage[] = [
  { role: "user", content: "Order A-17 arrived broken. Please refund it and let me know." },
];
const first = await agent("claude-haiku-5-5").generate({ messages });
messages.push(...first.responseMessages);

// The refund waits for approval. Approve it, then continue on a different model.
const approvals: ToolApprovalResponse[] = first.content
  .filter((p) => p.type === "tool-approval-request")
  .map((p) => ({ type: "tool-approval-response", approvalId: p.approvalId, approved: true }));
console.log(`approval requests: ${approvals.length}`);
messages.push({ role: "tool", content: approvals });

const second = await agent("gpt-6-luna").generate({ messages });
console.log("tools called:", second.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)));
console.log("answer:", second.text);
