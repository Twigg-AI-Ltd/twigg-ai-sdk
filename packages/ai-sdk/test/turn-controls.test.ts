import { APICallError } from "@ai-sdk/provider";
import { generateText, jsonSchema, Output, streamText, tool } from "ai";
import { describe, expect, it } from "vitest";
import { createTwigg, turnTrigger } from "../src/index.js";

type Event = { event: string; data: unknown };

/** A Twigg SSE stream from events, ending with a `done`. */
function sse(events: Event[], stop = "end_turn"): string {
  const all: Event[] = [
    { event: "run", data: { chat_id: "c1", run_id: "r1", closed_tool_calls: [] } },
    ...events,
    {
      event: "done",
      data: {
        stop_reason: stop,
        usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0 },
        cost: "0.00001",
        cost_currency: "USD",
        pending_tool_calls: [],
        compaction: null,
        server_tools: null,
        model_served: "m",
        provider_response_id: null,
      },
    },
  ];
  return all.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
}
const text = (t: string): Event[] => [
  { event: "block_start", data: { kind: "text" } },
  { event: "delta", data: { kind: "text", text: t } },
  { event: "block_stop", data: {} },
];

/** /responses answers with `stream` (or an error), other paths from `routes`. */
function api(stream: string | { status: number; error: object }, routes: Record<string, unknown> = {}) {
  const requests: Array<{ path: string; body?: Record<string, unknown> }> = [];
  const twigg = createTwigg({
    apiKey: "test",
    maxRetries: 0,
    fetch: (async (url: string, init: RequestInit) => {
      const path = new URL(String(url)).pathname.replace("/api/v1", "");
      requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith("/responses")) {
        if (typeof stream !== "string") return Response.json({ error: stream.error }, { status: stream.status });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      if (path in routes) return Response.json(routes[path]);
      return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
    }) as typeof fetch,
  });
  const sent = () => requests.find((r) => r.path.endsWith("/responses"))?.body;
  return { twigg, requests, sent };
}

const call = (name: string): Event[] => [
  { event: "block_start", data: { kind: "tool_call", tool_name: name, tool_use_id: "t1" } },
  { event: "delta", data: { kind: "tool_input", text: '{"city":"Leeds"}' } },
  { event: "block_stop", data: {} },
];

const weather = tool({ inputSchema: jsonSchema({ type: "object", properties: { city: { type: "string" } } }) });

describe("tool_choice", () => {
  it.each([
    ["required", "required"],
    [{ type: "tool", toolName: "weather" }, { type: "tool", name: "weather" }],
    ["none", "none"],
  ] as const)("%j is sent as %j", async (choice, wire) => {
    const { twigg, sent } = api(choice === "none" ? sse(text("ok")) : sse(call("weather"), "tool_use"));
    await generateText({ model: twigg("x", { chatId: "c" }), prompt: "hi", tools: { weather }, toolChoice: choice });
    expect(sent()?.tool_choice).toEqual(wire);
  });

  it("auto is left to the default", async () => {
    const { twigg, sent } = api(sse(text("ok")));
    await generateText({ model: twigg("x", { chatId: "c" }), prompt: "hi", tools: { weather }, toolChoice: "auto" });
    expect(sent()).not.toHaveProperty("tool_choice");
  });

  it("a downgraded forced choice answered in text fails the AI SDK's own check", async () => {
    // Claude cannot be forced to call a tool, so Twigg runs the turn as auto. If the model then
    // answers in text, the AI SDK throws, as it would for any provider that ignored the choice.
    const stream = sse([
      { event: "translation_warnings", data: { warnings: [{ code: "tool_choice_downgraded", model: "claude-haiku-5-5", requested: "required" }] } },
      ...text("It is sunny."),
    ]);
    const { twigg } = api(stream);
    await expect(
      generateText({ model: twigg("x", { chatId: "c" }), prompt: "hi", tools: { weather }, toolChoice: "required" }),
    ).rejects.toThrow(/tool choice was required/);
  });

  it("a downgrade becomes a standard AI SDK warning, in streams too", async () => {
    const stream = sse([
      { event: "translation_warnings", data: { warnings: [{ code: "tool_choice_downgraded", model: "claude-haiku-5-5", requested: "required" }] } },
      ...call("weather"),
    ], "tool_use");
    const { twigg } = api(stream);
    const r = streamText({ model: twigg("x", { chatId: "c" }), prompt: "hi", tools: { weather }, toolChoice: "required" });
    await r.consumeStream();
    expect(await r.warnings).toEqual([
      expect.objectContaining({ type: "compatibility", feature: "toolChoice" }),
    ]);
  });
});

describe("structured output", () => {
  const schema = jsonSchema<{ name: string; age: number }>({
    type: "object",
    properties: { name: { type: "string" }, age: { type: "integer" } },
    required: ["name", "age"],
    additionalProperties: false,
  });

  it("Output.object goes out as response_format and parses the JSON answer", async () => {
    const { twigg, sent } = api(sse(text('{"name":"Ada","age":36}')));
    const r = await generateText({
      model: twigg("x", { chatId: "c" }),
      prompt: "Invent a person",
      output: Output.object({ schema, name: "person" }),
    });
    expect(r.output).toEqual({ name: "Ada", age: 36 });
    expect(sent()?.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "person", schema: expect.objectContaining({ type: "object" }) },
    });
  });

  it("a model without structured outputs warns", async () => {
    const stream = sse([
      { event: "translation_warnings", data: { warnings: [{ code: "structured_output_unsupported", model: "old-model" }] } },
      ...text('{"name":"Ada","age":36}'),
    ]);
    const { twigg } = api(stream);
    const r = await generateText({ model: twigg("x", { chatId: "c" }), prompt: "p", output: Output.object({ schema }) });
    expect(r.warnings).toContainEqual(expect.objectContaining({ type: "unsupported", feature: "responseFormat" }));
  });

  it("a schema whose root is not an object is not sent, with a warning", async () => {
    const { twigg } = api(sse(text("[]")));
    const model = twigg("x", { chatId: "c" });
    const r = await model.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "p" }] }],
      responseFormat: { type: "json", schema: { type: "array" } },
    });
    expect(r.request?.body).not.toHaveProperty("response_format");
    expect(r.warnings).toContainEqual(expect.objectContaining({ feature: "responseFormat" }));
  });
});

describe("reasoning", () => {
  it("maps the AI SDK setting, and the provider option wins", async () => {
    const a = api(sse(text("ok")));
    await generateText({ model: a.twigg("x", { chatId: "c" }), prompt: "p", reasoning: "xhigh" });
    expect(a.sent()?.reasoning_effort).toBe("x_high");
    const b = api(sse(text("ok")));
    await generateText({ model: b.twigg("x", { chatId: "c", reasoningEffort: "low" }), prompt: "p", reasoning: "high" });
    expect(b.sent()?.reasoning_effort).toBe("low");
  });
});

describe("regenerate and edit", () => {
  // The latest turn: a prompt sent with UI id u2 (part p9), and its answer.
  const history = {
    data: [
      { id: "p8", ordinal: 8, role: "user", part: { type: "prompt", text: "older" }, client_data: { messageId: "u1" }, created_at: "" },
      { id: "p9", ordinal: 9, role: "user", part: { type: "prompt", text: "latest" }, client_data: { messageId: "u2" }, created_at: "" },
      { id: "p10", ordinal: 10, role: "assistant", part: { type: "message", text: "answer" }, created_at: "" },
    ],
    first_ordinal: 8,
    last_ordinal: 10,
    has_more: false,
  };
  const routes = { "/chats/external/chat-1/history": history };

  it("turnTrigger reads useChat's request", () => {
    expect(turnTrigger({ trigger: "regenerate-message", messageId: "a" })).toBe("regenerate");
    expect(turnTrigger({ trigger: "submit-message", messageId: "u2" })).toBe("edit");
    expect(turnTrigger({ trigger: "submit-message" })).toBeUndefined();
  });

  it("turnTrigger tells a tool-approval continuation from an edit", () => {
    // useChat continues a turn after an approval with the assistant message's id.
    const reply = { id: "u2-reply", role: "assistant" };
    expect(turnTrigger({ trigger: "submit-message", messageId: "u2-reply", message: reply })).toBeUndefined();
    const edited = { id: "u2", role: "user" };
    expect(turnTrigger({ trigger: "submit-message", messageId: "u2", message: edited })).toBe("edit");
  });

  it("tool results after an approval continue the turn, even when marked as an edit", async () => {
    const { twigg, requests, sent } = api(sse(text("It is 12°C.")), routes);
    const run = tool({
      inputSchema: jsonSchema({ type: "object", properties: { city: { type: "string" } } }),
      needsApproval: true,
      execute: async () => ({ celsius: 12 }),
    });
    // What the route used to build from useChat's approval re-send: trigger "edit" and the
    // assistant message's id.
    const r = await generateText({
      model: twigg("x", { externalId: "chat-1", messageId: "u2-reply", trigger: "edit" }),
      tools: { weather: run },
      messages: [
        {
          role: "assistant",
          content: [
            { type: "tool-call", toolCallId: "t1", toolName: "weather", input: { city: "Leeds" } },
            { type: "tool-approval-request", approvalId: "a1", toolCallId: "t1" },
          ],
        },
        { role: "tool", content: [{ type: "tool-approval-response", approvalId: "a1", approved: true }] },
      ],
    });
    expect(r.text).toBe("It is 12°C.");
    expect(sent()).not.toHaveProperty("trigger");
    expect(sent()?.input).toEqual([
      expect.objectContaining({ type: "tool_result", tool_use_id: "t1", text: '{"celsius":12}' }),
    ]);
    expect(requests.some((q) => q.path.endsWith("/history"))).toBe(false);
  });

  it("regenerate rewinds to the last prompt's part id with no new input", async () => {
    const { twigg, sent } = api(sse(text("again")), routes);
    const r = await generateText({
      model: twigg("x", { externalId: "chat-1", messageId: "u2", trigger: "regenerate" }),
      messages: [{ role: "user", content: "latest" }],
    });
    expect(r.text).toBe("again");
    expect(sent()).toMatchObject({ trigger: "regenerate", message_id: "p9", input: [] });
    // A fresh key per regenerate (the Twigg SDK makes one), so a second regenerate runs again.
    expect(String(sent()?.idempotency_key)).not.toMatch(/^u2-/);
  });

  it("routine notices go to providerMetadata, not the warning log", async () => {
    const stream = sse([
      { event: "translation_warnings", data: { warnings: [{ code: "foreign_artifacts_stripped", count: 1 }] } },
      ...text("ok"),
    ]);
    const { twigg } = api(stream);
    const r = streamText({ model: twigg("x", { chatId: "c" }), prompt: "p" });
    await r.consumeStream();
    expect(await r.warnings).toEqual([]);
    expect((await r.providerMetadata)?.twigg?.notices).toEqual([{ code: "foreign_artifacts_stripped", count: 1 }]);
  });

  it("edit sends the new prompt in the old one's place, keeping the UI id", async () => {
    const { twigg, sent } = api(sse(text("edited")), routes);
    await generateText({
      model: twigg("x", { externalId: "chat-1", messageId: "u2", trigger: "edit" }),
      messages: [{ role: "user", content: "latest, reworded" }],
    });
    expect(sent()).toMatchObject({
      trigger: "edit",
      message_id: "p9",
      input: [{ type: "prompt", text: "latest, reworded", client_data: { messageId: "u2" } }],
    });
  });

  it("an older message is refused before anything is sent", async () => {
    const { twigg, requests } = api(sse(text("x")), routes);
    const call = generateText({
      model: twigg("x", { externalId: "chat-1", messageId: "u1", trigger: "edit" }),
      messages: [{ role: "user", content: "older, reworded" }],
    });
    await expect(call).rejects.toSatisfy(
      (e) => APICallError.isInstance(e) && e.statusCode === 422 && /latest message/.test(e.message),
    );
    expect(requests.some((r) => r.path.endsWith("/responses"))).toBe(false);
  });

  it("the API's rewind_not_latest gets the same explanation", async () => {
    const { twigg } = api({ status: 422, error: { code: "rewind_not_latest", message: "not latest" } }, routes);
    const r = streamText({
      model: twigg("x", { externalId: "chat-1", messageId: "u2", trigger: "regenerate" }),
      messages: [{ role: "user", content: "latest" }],
      maxRetries: 0,
    });
    let error: unknown;
    for await (const p of r.fullStream) if (p.type === "error") error = p.error;
    expect(APICallError.isInstance(error) && (error as APICallError).message).toMatch(/latest message/);
  });
});

describe("errors", () => {
  it("are APICallErrors carrying Twigg's code and hint", async () => {
    const { twigg } = api({ status: 402, error: { code: "insufficient_balance", message: "Balance too low", hint: "Top up at twigg.ai/billing" } });
    const call = generateText({ model: twigg("x", { chatId: "c" }), prompt: "p", maxRetries: 0 });
    await expect(call).rejects.toSatisfy(
      (e) =>
        APICallError.isInstance(e) &&
        e.statusCode === 402 &&
        !e.isRetryable &&
        /Top up/.test(e.message) &&
        (e.data as { code: string }).code === "insufficient_balance",
    );
  });

  it("only a busy chat is left for the AI SDK to retry; the Twigg client retried the rest", async () => {
    const busy = api({ status: 409, error: { code: "chat_busy", message: "A turn is running." } });
    const limited = api({ status: 429, error: { code: "rate_limited", message: "Slow down." } });
    const opts = { prompt: [{ role: "user" as const, content: [{ type: "text" as const, text: "p" }] }] };
    const errorOf = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as APICallError);
    const b = await errorOf(busy.twigg("x", { chatId: "c" }).doGenerate(opts));
    const l = await errorOf(limited.twigg("x", { chatId: "c" }).doGenerate(opts));
    expect(b?.isRetryable).toBe(true);
    expect(b?.message).toMatch(/Another turn is running/);
    expect(l?.isRetryable).toBe(false);
    expect(l?.message).toMatch(/Wait a moment/);
  });

  it("say what to do next when the API sends no hint", async () => {
    const { twigg } = api({ status: 402, error: { code: "insufficient_balance", message: "Balance too low." } });
    const call = generateText({ model: twigg("x", { chatId: "c" }), prompt: "p", maxRetries: 0 });
    await expect(call).rejects.toThrow(/Add credit/);
  });
});

describe("attachments", () => {
  const policy = (mime_types: string[], max: number) => ({ mime_types, max_bytes_per_attachment: max });
  const models = [
    {
      name: "vision",
      media: {
        configured: true,
        max_attachments_per_part: 4,
        user: policy(["image/*"], 4),
        assistant: policy([], 0),
        tool_result: policy([], 0),
      },
    },
  ];
  const image = (bytes: number, mediaType = "image/png") => ({
    role: "user" as const,
    content: [
      { type: "text" as const, text: "what is this?" },
      { type: "file" as const, mediaType, data: new Uint8Array(bytes) },
    ],
  });

  it("one that fits is sent", async () => {
    const { twigg, sent } = api(sse(text("a cat")), { "/models": models });
    await generateText({ model: twigg("vision", { chatId: "c" }), messages: [image(3)] });
    expect(sent()?.input).toEqual([expect.objectContaining({ media: [expect.objectContaining({ mime: "image/png" })] })]);
  });

  it.each([
    ["too large", image(5), /at most 4/],
    ["the wrong type", image(3, "application/pdf"), /does not accept application\/pdf/],
  ])("one %s is refused before anything is sent", async (_, message, why) => {
    const { twigg, requests } = api(sse(text("never")), { "/models": models });
    const call = generateText({ model: twigg("vision", { chatId: "c" }), messages: [message], maxRetries: 0 });
    await expect(call).rejects.toSatisfy(
      (e) =>
        APICallError.isInstance(e) &&
        e.statusCode === 413 &&
        !e.isRetryable &&
        why.test(e.message) &&
        /pick a model that accepts it/.test(e.message),
    );
    expect(requests.some((r) => r.path.endsWith("/responses"))).toBe(false);
  });

  it("text-only turns do not fetch the catalogue, and a model missing from it is left to the API", async () => {
    const plain = api(sse(text("hi")), { "/models": models });
    await generateText({ model: plain.twigg("vision", { chatId: "c" }), prompt: "hello" });
    expect(plain.requests.some((r) => r.path === "/models")).toBe(false);

    const unknown = api(sse(text("ok")), { "/models": models });
    await generateText({ model: unknown.twigg("other", { chatId: "c" }), messages: [image(50)] });
    expect(unknown.sent()?.input).toHaveLength(1);
  });
});
