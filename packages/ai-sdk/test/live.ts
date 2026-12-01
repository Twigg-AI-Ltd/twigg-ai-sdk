// Live check against the Twigg API. Needs TWIGG_API_KEY (see .env).
//   pnpm live   (reads ../../.env)
//
// Native route (what a useChat app's route does), end to end:
//   1. a message with a tool loop, read the way useChat reads it;
//   2. a tool that needs approval: pause, approve in the "browser", continue into the same message;
//   3. reload with loadUIMessages: same ids, tool parts settled;
//   4. regenerate the last answer; a stale edit is refused.
// Provider (AI SDK Core):
//   5. memory across models with no history sent;
//   6. a repeated request with the same messageId returns the first answer.
// Everything goes in the `ai-sdk-live` namespace, deleted at the end.
import { Twigg, tool as twiggTool } from "@twigg/sdk";
import { generateText, readUIMessageStream, type UIMessage, type UIMessageChunk } from "ai";
import {
  loadUIMessages,
  readChatRequest,
  replyId,
  toUIMessageStream,
  twiggRequest,
} from "../src/index.js";
import { createTwigg } from "../src/provider/index.js";

const NS = "ai-sdk-live";
const MODEL = process.env.MODEL_A ?? "claude-haiku-5-5";
const OTHER = process.env.MODEL_B ?? "gpt-6-luna";
const twigg = new Twigg();
let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const post = (id: string, message: UIMessage, extra: { trigger?: string; messageId?: string } = {}) =>
  new Request("http://app.test/api/chat", {
    method: "POST",
    body: JSON.stringify(
      twiggRequest({ id, messages: [message], trigger: extra.trigger ?? "submit-message", messageId: extra.messageId }).body,
    ),
  });
const user = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });

async function assemble(stream: ReadableStream<UIMessageChunk>, message?: UIMessage) {
  let last: UIMessage | undefined;
  let error: string | undefined;
  const chunks: UIMessageChunk[] = [];
  const tee = stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(c, ctl) {
        chunks.push(c);
        if (c.type === "error") error = c.errorText;
        ctl.enqueue(c);
      },
    }),
  );
  for await (const m of readUIMessageStream({ stream: tee, message })) last = m;
  if (error) throw new Error(`stream error: ${error}`);
  return { message: last as UIMessage, chunks };
}
const describe = (m: UIMessage) =>
  m.parts
    .filter((p) => p.type !== "step-start")
    .map((p) => (p.type === "text" ? JSON.stringify(p.text.slice(0, 60)) : "state" in p ? `${p.type}(${p.state})` : p.type))
    .join(" ");

const weather = twiggTool<{ city: string }>({
  name: "weather",
  description: "Current temperature in a city, in Celsius",
  inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  run: ({ city }) => ({ city, celsius: city.toLowerCase() === "london" ? 11 : 24 }),
});
let deleted = "";
const deleteFile = twiggTool<{ path: string }>({
  name: "delete_file",
  description: "Delete a file",
  inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  needsApproval: true,
  run: ({ path }) => {
    deleted = path;
    return `deleted ${path}`;
  },
});
const tools = [weather, deleteFile];
const run = (chat: Awaited<ReturnType<typeof readChatRequest>>) =>
  twigg.responses.runToolsByExternalId(
    chat.id,
    { ...chat.request, model: MODEL, tools, chat: { namespace: NS, title: "AI SDK live" } }
  );

try {
  const id = `live-${Date.now()}`;
  console.log(`chat id: ${id}, model ${MODEL}\n`);

  // 1 ----------------------------------------------------------------------------------------
  console.log("1. tool loop");
  const c1 = await readChatRequest(post(id, user("u1", "Is it warmer in London or Lisbon? Use the tool for both.")), twigg, { namespace: NS, tools });
  const r1 = await assemble(toUIMessageStream(run(c1), { chat: c1 }));
  console.log(`  ${describe(r1.message)}`);
  check(r1.message.id === replyId("u1"), "answer streamed under replyId(u1)");
  check(r1.message.parts.some((p) => p.type === "tool-weather" && p.state === "output-available"), "weather ran");
  const meta = r1.message.metadata as { cost?: number; model?: string } | undefined;
  check(typeof meta?.cost === "number", `cost in metadata (${meta?.cost} via ${meta?.model})`);

  // 2 ----------------------------------------------------------------------------------------
  console.log("2. approval");
  const c2 = await readChatRequest(post(id, user("u2", "Now delete the file notes.txt with the tool.")), twigg, { namespace: NS, tools });
  const r2 = await assemble(toUIMessageStream(run(c2), { chat: c2 }));
  console.log(`  ${describe(r2.message)}`);
  const asked = r2.message.parts.find((p) => p.type === "tool-delete_file");
  check(asked?.type === "tool-delete_file" && asked.state === "approval-requested", "paused for approval");
  check(deleted === "", "nothing deleted yet");
  const approved = {
    ...r2.message,
    parts: r2.message.parts.map((p) =>
      p.type === "tool-delete_file" && p.state === "approval-requested"
        ? { ...p, state: "approval-responded", approval: { id: p.approval.id, approved: true } }
        : p,
    ),
  } as UIMessage;
  const c3 = await readChatRequest(post(id, approved, { messageId: approved.id }), twigg, { namespace: NS, tools });
  check(c3.kind === "continue" && c3.request.approvals?.length === 1, "continuation read the approval");
  const r3 = await assemble(toUIMessageStream(run(c3), { chat: c3 }), approved);
  console.log(`  ${describe(r3.message)}`);
  check(deleted === "notes.txt", "the approved call ran with the model's arguments");
  check(r3.message.id === replyId("u2"), "continued into the same message");

  // 3 ----------------------------------------------------------------------------------------
  console.log("3. reload");
  const loaded = await loadUIMessages(twigg, id, { namespace: NS, tools });
  for (const m of loaded) console.log(`  ${m.role.padEnd(9)} ${m.id.padEnd(9)} ${describe(m)}`);
  check(JSON.stringify(loaded.map((m) => m.id)) === JSON.stringify(["u1", replyId("u1"), "u2", replyId("u2")]), "same ids as streamed");
  check((await loadUIMessages(twigg, id, { namespace: "someone-else" })).length === 0, "other namespace sees nothing");
  const forged = { ...approved, parts: approved.parts };
  const intruder = await readChatRequest(post(id, forged), twigg, { namespace: "someone-else", tools }).catch(
    (e: { status?: number }) => e,
  );
  check((intruder as { status?: number }).status === 404, "another namespace's request is refused before reading anything");

  // 4 ----------------------------------------------------------------------------------------
  console.log("4. regenerate and a stale edit");
  const c4 = await readChatRequest(post(id, user("u2", "Now delete the file notes.txt with the tool."), { trigger: "regenerate-message", messageId: replyId("u2") }), twigg, { namespace: NS, tools });
  check(c4.kind === "regenerate" && c4.replyId === replyId("u2"), "regenerate targets the last answer");
  const stale = await readChatRequest(post(id, user("u1", "older"), { messageId: "u1" }), twigg, { namespace: NS, tools }).catch((e: { status?: number }) => e);
  check((stale as { status?: number }).status === 409, "editing an older message is refused with 409");

  // 5 ----------------------------------------------------------------------------------------
  console.log("5. provider: memory across models");
  const provider = createTwigg();
  const pid = `live-provider-${Date.now()}`;
  await generateText({
    model: provider(MODEL, { chatId: pid, chat: { namespace: NS } }),
    prompt: "Remember this code word: pineapple-42. Reply with just 'ok'.",
  });
  const t2 = await generateText({ model: provider(OTHER, { chatId: pid }), prompt: "What was the code word?" });
  console.log(`  [${OTHER}] ${t2.text.slice(0, 80)}`);
  check(t2.text.includes("pineapple-42"), "the other model remembered, with no history sent");

  // 6 ----------------------------------------------------------------------------------------
  console.log("6. provider: repeated request");
  const ask = () =>
    generateText({
      model: provider(MODEL, { chatId: `${pid}-dup`, chat: { namespace: NS }, messageId: "ui-msg-1" }),
      prompt: "Pick a random number between 1 and 1000000. Reply with only the number.",
    });
  const [d1, d2] = [await ask(), await ask()];
  check(d1.text === d2.text, `same answer twice (${d1.text})`);
} catch (error) {
  failures++;
  console.error("FAILED:", error);
} finally {
  const gone = await twigg.chats.deleteByNamespace(NS).catch(() => undefined);
  console.log(`\ncleaned up ${NS}: ${JSON.stringify(gone)}`);
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  process.exitCode = failures ? 1 : 0;
}
