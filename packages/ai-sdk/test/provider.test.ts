import { readFileSync } from "node:fs";
import type { HistoryPart } from "@twigg/sdk";
import { generateText, jsonSchema, streamText, tool } from "ai";
import { describe, expect, it } from "vitest";
import { loadUIMessages, toUIMessages } from "../src/index.js";
import { newInput } from "../src/provider/convert-prompt.js";
import { createTwigg } from "../src/provider/index.js";

const fixture = (name: string, ext: "sse" | "json") =>
  readFileSync(new URL(`./fixtures/${name}.${ext}`, import.meta.url), "utf8");

/** A Twigg client whose /responses calls replay a recorded production stream. */
function replay(name: string) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const twigg = createTwigg({
    apiKey: "test",
    maxRetries: 0,
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response(fixture(name, "sse"), { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch,
  });
  return { twigg, requests };
}

const writeFile = tool({
  inputSchema: jsonSchema<{ path: string; content: string }>({
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
  }),
});

describe("streamText over recorded Twigg streams", () => {
  for (const name of ["text-only", "reasoning-claude", "text-and-tool-gemini", "tool-call-args"]) {
    it(name, async () => {
      const expected = JSON.parse(fixture(name, "json"));
      const { twigg, requests } = replay(name);
      const result = streamText({
        model: twigg("claude-sonnet-5", { chatId: "chat-1" }),
        system: "Be brief.",
        messages: [
          { role: "user", content: "old question" },
          { role: "assistant", content: "old answer" },
          { role: "user", content: "new question" },
        ],
        tools: { write_file: writeFile },
      });

      expect(await result.text).toBe(
        expected.blocks.filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join(""),
      );
      expect((await result.toolCalls).map((c) => [c.toolCallId, c.toolName, c.input])).toEqual(
        expected.blocks
          .filter((b: { type: string }) => b.type === "tool_call")
          .map((b: { id: string; name: string; input: unknown }) => [b.id, b.name, b.input]),
      );
      expect(await result.finishReason).toBe(expected.stop_reason === "tool_use" ? "tool-calls" : "stop");
      const usage = await result.usage;
      expect(usage.outputTokens).toBe(expected.usage.output_tokens);
      expect(usage.outputTokenDetails.reasoningTokens).toBe(expected.usage.reasoning_tokens);
      expect((await result.providerMetadata)?.twigg).toMatchObject({
        runId: expected.run_id,
        chatId: expected.chat_id,
        cost: expected.cost,
      });

      // Only the new turn goes over the wire, to the external-id route.
      expect(requests).toHaveLength(1);
      expect(requests[0].url).toBe("https://api.twigg.ai/api/v1/chats/external/chat-1/responses");
      expect(requests[0].body).toMatchObject({
        model: "claude-sonnet-5",
        input: [{ type: "prompt", text: "new question" }],
        system: "Be brief.",
        tools: [{ name: "write_file" }],
      });
    });
  }

  it("chatId is your own id; twiggChatId is Twigg's", async () => {
    const { twigg, requests } = replay("text-only");
    const r = await generateText({ model: twigg("x", { chatId: "c1" }), prompt: "hi" });
    expect(r.text).toBe("Hello there, how are you?");
    expect(requests[0].url).toBe("https://api.twigg.ai/api/v1/chats/external/c1/responses");
    const other = replay("text-only");
    await generateText({ model: other.twigg("x", { twiggChatId: "c2" }), prompt: "hi" });
    expect(other.requests[0].url).toBe("https://api.twigg.ai/api/v1/chats/c2/responses");
  });

  it("providerOptions override the chat", async () => {
    const { twigg, requests } = replay("text-only");
    await generateText({
      model: twigg("x", { chatId: "a" }),
      prompt: "hi",
      providerOptions: { twigg: { chatId: "b", reasoningEffort: "low" } },
    });
    expect(requests[0].url).toContain("/chats/external/b/responses");
    expect(requests[0].body.reasoning_effort).toBe("low");
  });
});

describe("newInput", () => {
  it("sends tool results after the last assistant message", () => {
    const { input } = newInput([
      { role: "user", content: [{ type: "text", text: "weather?" }] },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "t1", toolName: "weather", input: { city: "x" } }],
      },
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "t1", toolName: "weather", output: { type: "json", value: { c: 3 } } },
        ],
      },
    ]);
    expect(input).toEqual([
      { type: "tool_result", tool_use_id: "t1", tool_name: "weather", text: '{"c":3}', is_error: false },
    ]);
  });

  it("sends images as media", () => {
    const { input, warnings } = newInput([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this?" },
          { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array([1, 2, 3]) } },
        ],
      },
    ]);
    expect(warnings).toEqual([]);
    expect(input).toEqual([
      { type: "prompt", text: "what is this?", media: [{ mime: "image/png", data_base64: "AQID" }] },
    ]);
  });

  it("skips approval responses quietly and sends the result", () => {
    const { input, warnings } = newInput([
      { role: "user", content: [{ type: "text", text: "delete temp.txt" }] },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "t", toolName: "rm", input: {} }] },
      {
        role: "tool",
        content: [
          { type: "tool-approval-response", approvalId: "a1", approved: false },
          { type: "tool-result", toolCallId: "t", toolName: "rm", output: { type: "execution-denied", reason: "not today" } },
        ],
      },
    ]);
    expect(warnings).toEqual([]);
    expect(input).toEqual([
      { type: "tool_result", tool_use_id: "t", tool_name: "rm", text: "Execution denied: not today", is_error: true },
    ]);
  });

  it("marks tool errors", () => {
    const { input } = newInput([
      { role: "assistant", content: [] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "t", toolName: "n", output: { type: "error-text", value: "boom" } }] },
    ]);
    expect(input[0]).toMatchObject({ is_error: true, text: "boom" });
  });
});

describe("toUIMessages", () => {
  const part = (ordinal: number, role: string, body: HistoryPart["part"]) =>
    ({ id: `p${ordinal}`, ordinal, role, part: body, created_at: "" }) as unknown as HistoryPart;

  it("groups a turn with tool calls into one assistant message", () => {
    const messages = toUIMessages([
      part(1, "user", { type: "prompt", text: "weather?" }),
      part(2, "assistant", { type: "tool_call", tool_use_id: "t1", tool_name: "weather", arguments: '{"city":"x"}' }),
      part(3, "user", { type: "tool_result", tool_use_id: "t1", tool_name: "weather", text: '{"c":3}', is_error: false, trust: "customer_data" }),
      part(4, "assistant", { type: "message", text: "It is 3C." }),
      part(5, "user", { type: "prompt", text: "thanks" }),
    ]);
    expect(messages).toEqual([
      { id: "p1", role: "user", parts: [{ type: "text", text: "weather?" }] },
      {
        id: "p1-reply",
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "tool-weather", toolCallId: "t1", state: "output-available", input: { city: "x" }, output: { c: 3 } },
          { type: "step-start" },
          { type: "text", text: "It is 3C.", state: "done" },
        ],
      },
      { id: "p5", role: "user", parts: [{ type: "text", text: "thanks" }] },
    ]);
  });

  it("uses the client's message id when one was stored, and derives the reply's", () => {
    const p = part(1, "user", { type: "prompt", text: "hi" });
    (p as { client_data?: unknown }).client_data = { messageId: "ui-1" };
    const messages = toUIMessages([p, part(2, "assistant", { type: "message", text: "hello" })]);
    expect(messages.map((m) => m.id)).toEqual(["ui-1", "ui-1-reply"]);
  });
});

describe("ToolLoopAgent", () => {
  it("runs on a Twigg model", async () => {
    const { ToolLoopAgent } = await import("ai");
    const { twigg, requests } = replay("text-only");
    const agent = new ToolLoopAgent({ model: twigg("claude-haiku-5-5", { chatId: "user-123" }) });
    const result = await agent.generate({ prompt: "Remember that my favourite editor is Neovim" });
    expect(result.text).toBe("Hello there, how are you?");
    expect(requests[0].body.input).toEqual([
      { type: "prompt", text: "Remember that my favourite editor is Neovim" },
    ]);
  });
});

/** A fake API: /responses replays a fixture (optionally edited), other paths answer from `routes`. */
function fakeApi(fixtureName: string, routes: Record<string, unknown> = {}, edit = (s: string) => s) {
  const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const twigg = createTwigg({
    apiKey: "test",
    maxRetries: 0,
    fetch: (async (url: string, init: RequestInit) => {
      const u = String(url);
      requests.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.endsWith("/responses"))
        return new Response(edit(fixture(fixtureName, "sse")), { headers: { "content-type": "text/event-stream" } });
      const path = new URL(u).pathname.replace("/api/v1", "");
      if (path in routes) return Response.json(routes[path]);
      return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
    }) as typeof fetch,
  });
  return { twigg, requests };
}

describe("gaps", () => {
  it("messageId becomes the idempotency key per step and is stored as client_data", async () => {
    const { twigg, requests } = fakeApi("text-only");
    await generateText({
      model: twigg("x", { chatId: "c", messageId: "msg-1" }),
      messages: [{ role: "user", content: "hi" }],
    });
    await generateText({
      model: twigg("x", { chatId: "c", messageId: "msg 1/ü" }),
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "t", toolName: "w", input: {} }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "t", toolName: "w", output: { type: "text", value: "ok" } }] },
      ],
    });
    expect(requests[0].body).toMatchObject({
      idempotency_key: expect.stringMatching(/^msg-1-0\.[0-9a-f]{32}$/),
      input: [{ type: "prompt", text: "hi", client_data: { messageId: "msg-1" } }],
    });
    expect(requests[1].body?.idempotency_key).toMatch(/^msg_1__-1\.[0-9a-f]{32}$/);
    // The same message id in another chat gets a different key.
    expect(requests[0].body?.idempotency_key).not.toBe(
      (await (async () => {
        const other = fakeApi("text-only");
        await generateText({ model: other.twigg("x", { chatId: "d", messageId: "msg-1" }), messages: [{ role: "user", content: "hi" }] });
        return other.requests[0].body?.idempotency_key;
      })()),
    );
  });

  it("surfaces compaction as a custom part", async () => {
    const { twigg } = fakeApi("text-only", {}, (s) =>
      s.replace("event: config_warnings", 'event: compacting\ndata: {"blocks":3,"in_progress_elsewhere":0}\n\nevent: config_warnings'),
    );
    const result = streamText({ model: twigg("x", { chatId: "c" }), prompt: "hi" });
    const custom = [];
    for await (const p of result.fullStream) if (p.type === "custom") custom.push(p);
    expect(custom).toMatchObject([
      { kind: "twigg.compacting", providerMetadata: { twigg: { blocks: 3, inProgressElsewhere: 0 } } },
    ]);
  });

  it("maps gateway model ids to catalogue names, once", async () => {
    const { twigg, requests } = fakeApi("text-only", {
      "/models": [{ name: "claude-sonnet-5-5" }, { name: "gemini-3.1-flash-lite" }, { name: "openrouter/claude-sonnet-5" }],
    });
    await generateText({ model: twigg("anthropic/claude-sonnet-5.5", { chatId: "c" }), prompt: "a" });
    await generateText({ model: twigg("google/gemini-3.1-flash-lite", { chatId: "c" }), prompt: "b" });
    await generateText({ model: twigg("openrouter/claude-sonnet-5", { chatId: "c" }), prompt: "c" });
    const bodies = requests.filter((r) => r.body).map((r) => r.body?.model);
    expect(bodies).toEqual(["claude-sonnet-5-5", "gemini-3.1-flash-lite", "openrouter/claude-sonnet-5"]);
    expect(requests.filter((r) => r.url.endsWith("/models"))).toHaveLength(1);
    await expect(generateText({ model: twigg("openai/gpt-nope", { chatId: "c" }), prompt: "d" })).rejects.toThrow(
      /no catalogue model matches/,
    );
  });

  it("loadUIMessages refuses a chat from another namespace", async () => {
    const history = { data: [{ id: "p1", ordinal: 1, role: "user", part: { type: "prompt", text: "secret" }, created_at: "" }], first_ordinal: 1, last_ordinal: 1, has_more: false };
    const { twigg } = fakeApi("text-only", {
      "/chats/external/mine": { id: "c1", namespace: "app/users/alice" },
      "/chats/external/theirs": { id: "c2", namespace: "app/users/bob" },
      "/chats/external/mine/history": history,
      "/chats/external/theirs/history": history,
    });
    expect(await loadUIMessages(twigg.client, "mine", { namespace: "app/users/alice" })).toHaveLength(1);
    expect(await loadUIMessages(twigg.client, "theirs", { namespace: "app/users/alice" })).toEqual([]);
    expect(await loadUIMessages(twigg.client, "missing", { namespace: "app/users/alice" })).toEqual([]);
  });
});
