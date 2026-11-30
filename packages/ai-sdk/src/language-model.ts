import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
  SharedV4Warning,
} from "@ai-sdk/provider";
import type { OpenChatRequest, ReasoningEffort, ResponseStream, Twigg, Usage } from "@twigg/sdk";
import { newInput, stepIndex, toTools } from "./convert-prompt.js";
import { resolveModelId } from "./models.js";

/** Which Twigg chat a model instance talks to. Set one of the two. */
export interface TwiggChatSettings {
  /** Twigg's own chat id. */
  chatId?: string;
  /**
   * Your own id for the conversation, such as useChat's chat id. The chat is created on the
   * first turn, so there is nothing to store or map.
   */
  externalId?: string;
  /** How to create the chat when `externalId` names no chat yet (namespace, title, metadata). */
  chat?: OpenChatRequest;
  reasoningEffort?: ReasoningEffort;
  /**
   * The id of the UI message this turn answers, such as useChat's last message id. It becomes
   * the idempotency key (with the step number), so a repeated request returns the first answer
   * instead of running a second turn, and it is stored with the prompt so `loadChat` returns the
   * message under the same id.
   */
  messageId?: string;
}

/** Per-call overrides, passed as `providerOptions: { twigg: { ... } }`. */
export type TwiggProviderOptions = TwiggChatSettings;

export class TwiggLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = "twigg";
  readonly supportedUrls = {};

  constructor(
    readonly modelId: string,
    private readonly settings: TwiggChatSettings,
    private readonly client: () => Twigg,
  ) {}

  private async start(options: LanguageModelV4CallOptions) {
    const overrides = (options.providerOptions?.twigg ?? {}) as TwiggProviderOptions;
    const target = { ...this.settings, ...overrides };
    const warnings: SharedV4Warning[] = [];

    const { input, system, warnings: inputWarnings } = newInput(options.prompt, {
      messageId: target.messageId,
    });
    warnings.push(...inputWarnings);
    const tools = toTools(options.tools, warnings);

    for (const [feature, value] of Object.entries({
      temperature: options.temperature,
      topP: options.topP,
      topK: options.topK,
      seed: options.seed,
      stopSequences: options.stopSequences,
      presencePenalty: options.presencePenalty,
      frequencyPenalty: options.frequencyPenalty,
      responseFormat: options.responseFormat?.type === "json" ? options.responseFormat : undefined,
    }))
      if (value !== undefined) warnings.push({ type: "unsupported", feature });
    if (options.toolChoice && options.toolChoice.type !== "auto")
      warnings.push({ type: "unsupported", feature: "toolChoice", details: options.toolChoice.type });

    if (input.length === 0)
      throw new Error("Twigg: nothing new to send. The prompt ends with an assistant message.");

    const model = await resolveModelId(this.modelId, this.client());
    const body = {
      model,
      ...(target.messageId
        ? { idempotency_key: idempotencyKey(target.messageId, stepIndex(options.prompt)) }
        : {}),
      input,
      ...(system ? { system } : {}),
      ...(tools ? { tools } : {}),
      ...(options.maxOutputTokens ? { max_tokens: options.maxOutputTokens } : {}),
      ...(target.reasoningEffort ? { reasoning_effort: target.reasoningEffort } : {}),
    };
    const streamOptions = { signal: options.abortSignal, abortRun: true };

    let stream: ResponseStream;
    if (target.externalId) {
      stream = this.client().responses.createByExternalId(
        target.externalId,
        { ...body, ...(target.chat ? { chat: target.chat } : {}) },
        streamOptions,
      );
    } else if (target.chatId) {
      stream = this.client().responses.create(target.chatId, body, streamOptions);
    } else {
      throw new Error("Twigg: pass `chatId` or `externalId`, in settings or providerOptions.twigg.");
    }
    return { stream, warnings, body };
  }

  async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
    const { stream, warnings, body } = await this.start(options);
    const includeRaw = options.includeRawChunks;

    const parts = new ReadableStream<LanguageModelV4StreamPart>({
      async start(controller) {
        controller.enqueue({ type: "stream-start", warnings });
        let open: { kind: string; id: string; toolName?: string; input: string } | undefined;
        let n = 0;
        let runId: string | undefined;
        let chatId: string | undefined;

        const close = () => {
          if (!open) return;
          if (open.kind === "text" || open.kind === "refusal")
            controller.enqueue({ type: "text-end", id: open.id });
          else if (open.kind === "reasoning")
            controller.enqueue({ type: "reasoning-end", id: open.id });
          else if (open.kind === "tool_call") {
            controller.enqueue({ type: "tool-input-end", id: open.id });
            controller.enqueue({
              type: "tool-call",
              toolCallId: open.id,
              toolName: open.toolName!,
              input: open.input || "{}",
            });
          }
          open = undefined;
        };

        try {
          for await (const event of stream) {
            if (includeRaw) controller.enqueue({ type: "raw", rawValue: event });
            switch (event.event) {
              case "run":
                runId = event.data.run_id;
                chatId = event.data.chat_id;
                controller.enqueue({ type: "response-metadata", id: runId, modelId: body.model });
                break;
              case "block_start": {
                close();
                const d = event.data;
                if (d.kind === "tool_call") {
                  open = { kind: d.kind, id: d.tool_use_id, toolName: d.tool_name, input: "" };
                  controller.enqueue({ type: "tool-input-start", id: d.tool_use_id, toolName: d.tool_name });
                } else {
                  open = { kind: d.kind, id: String(n++), input: "" };
                  controller.enqueue({
                    type: d.kind === "reasoning" ? "reasoning-start" : "text-start",
                    id: open.id,
                  });
                }
                break;
              }
              case "delta": {
                const d = event.data;
                if (!open) break;
                if (d.kind === "tool_input") {
                  open.input += d.text;
                  controller.enqueue({ type: "tool-input-delta", id: open.id, delta: d.text });
                } else if (d.kind === "reasoning") {
                  controller.enqueue({ type: "reasoning-delta", id: open.id, delta: d.text });
                } else {
                  controller.enqueue({ type: "text-delta", id: open.id, delta: d.text });
                }
                break;
              }
              case "block_stop":
                close();
                break;
              case "done":
                close();
                controller.enqueue({
                  type: "finish",
                  usage: toUsage(event.data.usage),
                  finishReason: toFinish(event.data.stop_reason),
                  providerMetadata: {
                    twigg: {
                      runId: runId ?? null,
                      chatId: chatId ?? null,
                      cost: event.data.cost,
                      costCurrency: event.data.cost_currency,
                      modelServed: event.data.model_served,
                      compacted: event.data.compaction != null,
                    },
                  },
                });
                break;
              case "recovered": {
                // The connection dropped and the SDK rebuilt the turn from history. Emit what
                // was not streamed as whole blocks.
                close();
                const r = event.data;
                for (const block of r.blocks) {
                  const id = String(n++);
                  if (block.type === "tool_call") {
                    controller.enqueue({
                      type: "tool-call",
                      toolCallId: block.call.id,
                      toolName: block.call.name,
                      input: block.call.rawInput || "{}",
                    });
                  } else if (block.type === "reasoning") {
                    controller.enqueue({ type: "reasoning-start", id });
                    controller.enqueue({ type: "reasoning-delta", id, delta: block.text });
                    controller.enqueue({ type: "reasoning-end", id });
                  } else {
                    controller.enqueue({ type: "text-start", id });
                    controller.enqueue({ type: "text-delta", id, delta: block.text });
                    controller.enqueue({ type: "text-end", id });
                  }
                }
                controller.enqueue({
                  type: "finish",
                  usage: toUsage(r.usage),
                  finishReason: toFinish(r.stopReason),
                  providerMetadata: {
                    twigg: { runId: r.runId, chatId: r.chatId, cost: r.cost, recovered: true },
                  },
                });
                break;
              }
              case "error":
                close();
                controller.enqueue({ type: "error", error: event.data });
                break;
              case "compacting":
                // Twigg is summarising earlier messages before the model runs. Surfaces in
                // useChat as a `custom` part with kind "twigg.compacting".
                controller.enqueue({
                  type: "custom",
                  kind: "twigg.compacting",
                  providerMetadata: {
                    twigg: {
                      blocks: event.data.blocks,
                      inProgressElsewhere: event.data.in_progress_elsewhere,
                    },
                  },
                });
                break;
              default:
                // config_warnings, translation_warnings: nothing to map.
                break;
            }
          }
        } catch (error) {
          controller.enqueue({ type: "error", error });
        }
        controller.close();
      },
    });

    return { stream: parts, request: { body } };
  }

  async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    const { stream, warnings, body } = await this.start(options);
    const r = await stream.final();
    const content: LanguageModelV4Content[] = r.blocks.map((block) =>
      block.type === "tool_call"
        ? {
            type: "tool-call",
            toolCallId: block.call.id,
            toolName: block.call.name,
            input: block.call.rawInput || "{}",
          }
        : block.type === "reasoning"
          ? { type: "reasoning", text: block.text }
          : { type: "text", text: block.text },
    );
    return {
      content,
      finishReason: toFinish(r.stopReason),
      usage: toUsage(r.usage),
      warnings,
      request: { body },
      response: { id: r.runId, modelId: body.model },
      providerMetadata: {
        twigg: { runId: r.runId, chatId: r.chatId, cost: r.cost, costCurrency: r.costCurrency },
      },
    };
  }
}

/** Keys allow letters, digits and -._~ and are at most 128 characters. */
function idempotencyKey(messageId: string, step: number): string {
  return `${messageId.replace(/[^A-Za-z0-9._~-]/g, "_").slice(0, 100)}-${step}`;
}

function toUsage(u: Usage): LanguageModelV4Usage {
  return {
    inputTokens: {
      total: u.input_tokens + u.cache_read_tokens + u.cache_write_tokens,
      noCache: u.input_tokens,
      cacheRead: u.cache_read_tokens,
      cacheWrite: u.cache_write_tokens,
    },
    outputTokens: {
      total: u.output_tokens,
      text: u.output_tokens - u.reasoning_tokens,
      reasoning: u.reasoning_tokens,
    },
  };
}

function toFinish(reason: string): LanguageModelV4FinishReason {
  const unified: LanguageModelV4FinishReason["unified"] =
    reason === "end_turn" || reason === "stop_sequence"
      ? "stop"
      : reason === "tool_use"
        ? "tool-calls"
        : reason === "max_tokens"
          ? "length"
          : reason === "refusal"
            ? "content-filter"
            : reason === "aborted"
              ? "interrupted"
              : "other";
  return { unified, raw: reason };
}
