import { NoSuchModelError } from "@ai-sdk/provider";
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from "@ai-sdk/provider-utils";
import type { HistoryPart, ImportPart } from "@twigg/sdk";
import { generateText, jsonSchema, tool, type UIMessage, validateUIMessages } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMPORT_LIMIT, importUIMessages, toImportParts, toUIMessages } from "../src/index.js";
import { createTwigg, TwiggLanguageModel } from "../src/provider/index.js";

const weather = tool({
  inputSchema: jsonSchema<{ city: string }>({ type: "object", properties: { city: { type: "string" } }, required: ["city"] }),
  outputSchema: jsonSchema<{ celsius: number }>({ type: "object", properties: { celsius: { type: "number" } } }),
});

/** History as Twigg would return it for these import parts. */
function stored(parts: ImportPart[]): HistoryPart[] {
  return parts.map((p, i) => {
    const role = p.type === "prompt" || p.type === "tool_result" ? "user" : "assistant";
    const part =
      p.type === "tool_call"
        ? { type: "tool_call", tool_use_id: p.tool_use_id, tool_name: p.name, arguments: JSON.stringify(p.arguments) }
        : p.type === "tool_result"
          ? { ...p, text: p.text ?? "", is_error: p.is_error ?? false, trust: "customer_data" }
          : p;
    return { id: `p${i}`, ordinal: i, role, part, created_at: "" } as unknown as HistoryPart;
  });
}

const conversation: UIMessage[] = [
  { id: "u1", role: "user", parts: [{ type: "text", text: "Weather in Leeds and Oslo?" }] },
  {
    id: "a1",
    role: "assistant",
    parts: [
      { type: "step-start" },
      { type: "tool-weather", toolCallId: "t1", state: "output-available", input: { city: "Leeds" }, output: { celsius: 9 } },
      { type: "tool-weather", toolCallId: "t2", state: "output-error", input: { city: "Oslo" }, errorText: "timeout" },
      { type: "step-start" },
      { type: "text", text: "Leeds is 9C; Oslo failed." },
    ],
  },
  { id: "u2", role: "user", parts: [{ type: "text", text: "Thanks" }] },
];

describe("provider surface", () => {
  it("has no embedding or image models", () => {
    const twigg = createTwigg({ apiKey: "k" });
    expect(twigg.specificationVersion).toBe("v4");
    expect(() => twigg.embeddingModel("x")).toThrow(NoSuchModelError);
    expect(() => twigg.imageModel("x")).toThrow(NoSuchModelError);
  });
});

describe("workflow serialization", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips the model without the API key, and the copy still works", async () => {
    const twigg = createTwigg({ apiKey: "secret-key-123", baseURL: "https://api.example.test", maxRetries: 0 });
    const model = twigg("claude-haiku-5-5", { chatId: "chat-9", chat: { namespace: "users/u1" } });

    const serialized = TwiggLanguageModel[WORKFLOW_SERIALIZE](model);
    const json = JSON.stringify(serialized);
    expect(json).not.toContain("secret-key-123");
    expect(serialized).toMatchObject({
      modelId: "claude-haiku-5-5",
      config: { chat: { chatId: "chat-9", chat: { namespace: "users/u1" } }, client: { baseURL: "https://api.example.test" } },
    });

    // A resumed step reads the key from the environment.
    vi.stubEnv("TWIGG_API_KEY", "env-key");
    const seen: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
      const body = [
        'event: run\ndata: {"chat_id":"c","run_id":"r","closed_tool_calls":[]}\n\n',
        'event: block_start\ndata: {"kind":"text"}\n\n',
        'event: delta\ndata: {"kind":"text","text":"resumed"}\n\n',
        "event: block_stop\ndata: {}\n\n",
        'event: done\ndata: {"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1,"cache_read_tokens":0,"cache_write_tokens":0,"reasoning_tokens":0},"cost":null,"cost_currency":"USD","pending_tool_calls":[],"compaction":null,"server_tools":null,"model_served":"m","provider_response_id":null}\n\n',
      ].join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const resumed = TwiggLanguageModel[WORKFLOW_DESERIALIZE](JSON.parse(json));
    const r = await generateText({ model: resumed, prompt: "hi" });
    expect(r.text).toBe("resumed");
    expect(seen[0]).toEqual({ url: "https://api.example.test/api/v1/chats/external/chat-9/responses", auth: "Bearer env-key" });
  });
});

describe("loadUIMessages output", () => {
  it("passes the AI SDK's own validation, with typed tools", async () => {
    const messages = toUIMessages(stored(toImportParts(conversation)));
    await expect(validateUIMessages({ messages, tools: { weather } })).resolves.toBeTruthy();
  });
});

describe("importUIMessages", () => {
  it("converts UIMessages to import parts", () => {
    expect(toImportParts(conversation)).toEqual([
      { type: "prompt", text: "Weather in Leeds and Oslo?" },
      { type: "tool_call", tool_use_id: "t1", name: "weather", arguments: { city: "Leeds" } },
      { type: "tool_result", tool_use_id: "t1", tool_name: "weather", text: '{"celsius":9}' },
      { type: "tool_call", tool_use_id: "t2", name: "weather", arguments: { city: "Oslo" } },
      { type: "tool_result", tool_use_id: "t2", tool_name: "weather", text: "timeout", is_error: true },
      { type: "message", text: "Leeds is 9C; Oslo failed." },
      { type: "prompt", text: "Thanks" },
    ]);
  });

  it("round-trips: loading an imported chat gives the same conversation back", () => {
    const loaded = toUIMessages(stored(toImportParts(conversation)));
    const shape = (ms: UIMessage[]) =>
      ms.map((m) => ({
        role: m.role,
        parts: m.parts
          .filter((p) => p.type !== "step-start")
          // loadUIMessages marks finished text "done"; the source rows may not say.
          .map((p) => ("toolCallId" in p ? { tool: p.toolCallId, state: p.state } : { type: p.type, text: "text" in p ? p.text : undefined })),
      }));
    expect(shape(loaded)).toEqual(shape(conversation));
  });

  it("refuses more than the import limit, before sending anything", async () => {
    const twigg = createTwigg({ apiKey: "k", fetch: (() => { throw new Error("should not be called"); }) as unknown as typeof fetch });
    const long: UIMessage[] = Array.from({ length: IMPORT_LIMIT + 1 }, (_, i) => ({
      id: String(i),
      role: "user",
      parts: [{ type: "text", text: `m${i}` }],
    }));
    await expect(importUIMessages(twigg.client, "c", long)).rejects.toThrow(/at most 500/);
  });
});
