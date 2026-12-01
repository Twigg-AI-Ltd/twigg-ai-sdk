import {
  APICallError,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4Content,
  type LanguageModelV4FinishReason,
  type LanguageModelV4GenerateResult,
  type LanguageModelV4StreamPart,
  type LanguageModelV4StreamResult,
  type LanguageModelV4Usage,
  type SharedV4Warning,
} from "@ai-sdk/provider";
import {
  serializeModelOptions,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
} from "@ai-sdk/provider-utils";
import {
  type ClientOptions,
  type CreateResponseRequest,
  type HistoryPart,
  type OpenChatRequest,
  type ReasoningEffort,
  type ResponseStream,
  type SubmittedPart,
  Twigg,
  TwiggError,
  type Usage,
  media,
} from "@twigg/sdk";
import { newInput, stepIndex, toTools } from "./convert-prompt.js";
import { findModel, resolveModelId } from "./models.js";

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
  /** Overrides the AI SDK's `reasoning` setting. */
  reasoningEffort?: ReasoningEffort;
  /**
   * The id of the UI message this turn answers, such as useChat's last message id. It becomes
   * the idempotency key (with the step number), so a repeated request returns the first answer
   * instead of running a second turn, and it is stored with the prompt so `loadChat` returns the
   * message under the same id. With `trigger`, it is checked against the chat's last prompt.
   */
  messageId?: string;
  /**
   * Rewind the latest turn before this one runs. `regenerate` deletes the answer to the last
   * prompt and answers it again; `edit` replaces the last prompt with this call's new message.
   * Both are destructive and only reach the latest turn. `turnTrigger()` derives this from a
   * useChat request.
   */
  trigger?: "regenerate" | "edit";
}

/** Per-call overrides, passed as `providerOptions: { twigg: { ... } }`. */
export type TwiggProviderOptions = TwiggChatSettings;

/**
 * What a model is made from. Everything but `getClient` is plain JSON, so a model can cross a
 * workflow step boundary; the API key is never part of it and is read from the environment
 * (TWIGG_API_KEY) when a resumed model builds its own client.
 */
export interface TwiggModelConfig {
  chat: TwiggChatSettings;
  client?: Pick<ClientOptions, "baseURL" | "headers" | "timeout" | "maxRetries">;
  /** The provider's shared client. Not serialized. */
  getClient?: () => Twigg;
}

type Body = CreateResponseRequest;
type ChatRef = { externalId: string } | { chatId: string };

export class TwiggLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = "twigg";
  readonly supportedUrls = {};

  static [WORKFLOW_SERIALIZE](model: TwiggLanguageModel) {
    // Only the JSON parts: the shared client function and the API key are left behind.
    const config: { chat: TwiggChatSettings; client: object; headers?: Record<string, string> } = {
      chat: model.config.chat,
      client: model.config.client ?? {},
    };
    return serializeModelOptions({ modelId: model.modelId, config });
  }

  static [WORKFLOW_DESERIALIZE](options: { modelId: string; config: TwiggModelConfig }) {
    return new TwiggLanguageModel(options.modelId, options.config);
  }

  private ownClient: Twigg | undefined;

  constructor(
    readonly modelId: string,
    readonly config: TwiggModelConfig,
  ) {}

  private client(): Twigg {
    return this.config.getClient?.() ?? (this.ownClient ??= new Twigg(this.config.client ?? {}));
  }

  private async start(options: LanguageModelV4CallOptions) {
    const target = {
      ...this.config.chat,
      ...((options.providerOptions?.twigg ?? {}) as TwiggProviderOptions),
    };
    const ref: ChatRef | undefined = target.externalId
      ? { externalId: target.externalId }
      : target.chatId
        ? { chatId: target.chatId }
        : undefined;
    if (!ref)
      throw new Error(
        "Twigg: say which chat this turn belongs to, e.g. twigg(model, { externalId: chatId }).",
      );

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
    }))
      if (value !== undefined) warnings.push({ type: "unsupported", feature });

    const body: Body = {
      model: await resolveModelId(this.modelId, this.client()),
      input,
      ...(system ? { system } : {}),
      ...(tools ? { tools } : {}),
      ...(options.maxOutputTokens ? { max_tokens: options.maxOutputTokens } : {}),
      ...reasoning(target.reasoningEffort, options.reasoning),
      ...toolChoice(options.toolChoice, tools !== undefined),
      ...responseFormat(options.responseFormat, warnings),
    };

    // An edit replaces the last prompt, so it must carry one. A request with only tool results
    // continues the turn: useChat sends those (after a tool approval or a client-side tool
    // output) as "submit-message" with a messageId, which reads like an edit but is not.
    const trigger =
      target.trigger === "edit" && !input.some((p) => p.type === "prompt")
        ? undefined
        : target.trigger;

    if (trigger) {
      const prompt = await this.lastPrompt(ref);
      const stored = (prompt?.client_data as { messageId?: string } | null | undefined)?.messageId;
      if (!prompt || (target.messageId && stored && stored !== target.messageId))
        throw rewindError(body, prompt ? "stale" : "empty");
      body.trigger = trigger;
      body.message_id = prompt.id;
      // Regenerate answers the stored prompt again; edit sends the new one in its place.
      if (trigger === "regenerate") body.input = [];
      // No idempotency key: regenerating the same message twice must run twice.
    } else {
      if (input.length === 0)
        throw new Error("Twigg: nothing new to send. The prompt ends with an assistant message.");
      if (target.messageId)
        body.idempotency_key = idempotencyKey(ref, target.messageId, stepIndex(options.prompt));
    }

    const problems = await mediaProblems(body.model, body.input, this.client());
    if (problems.length) throw mediaError(body, problems);

    const streamOptions = { signal: options.abortSignal, abortRun: true };
    const stream: ResponseStream =
      "externalId" in ref
        ? this.client().responses.createByExternalId(
            ref.externalId,
            { ...body, ...(target.chat ? { chat: target.chat } : {}) },
            streamOptions,
          )
        : this.client().responses.create(ref.chatId, body, streamOptions);
    return { stream, warnings, body };
  }

  /** The chat's last prompt, newest first through history, with the UI id it was sent with. */
  private async lastPrompt(ref: ChatRef): Promise<HistoryPart | undefined> {
    const query = { include_client_data: true, limit: 50 } as const;
    const pages =
      "externalId" in ref
        ? this.client().chats.historyByExternalId(ref.externalId, query)
        : this.client().chats.history(ref.chatId, query);
    try {
      for await (const part of pages) if (part.part.type === "prompt") return part;
    } catch (error) {
      if (error instanceof TwiggError && error.status === 404) return undefined;
      throw error;
    }
    return undefined;
  }

  async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
    const { stream, warnings, body } = await this.start(options);
    // Submitting before returning turns a refused request (bad key, low balance, a stale
    // rewind) into a thrown APICallError, which the AI SDK retries or reports as usual.
    const runId = await stream.runId.catch((error) => {
      throw toApiError(error, body);
    });
    const includeRaw = options.includeRawChunks;

    const parts = new ReadableStream<LanguageModelV4StreamPart>({
      async start(controller) {
        // Twigg sends its warnings before any content, so stream-start waits for them.
        const notices: Notice[] = [];
        let started = false;
        let chatId: string | undefined;
        const begin = () => {
          if (started) return;
          started = true;
          controller.enqueue({ type: "stream-start", warnings });
          controller.enqueue({ type: "response-metadata", id: runId, modelId: body.model });
        };

        let open: { kind: string; id: string; toolName?: string; input: string } | undefined;
        let n = 0;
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
            if (event.event === "run") {
              chatId = event.data.chat_id;
              continue;
            }
            if (event.event === "config_warnings" || event.event === "translation_warnings") {
              for (const w of event.data.warnings) sortWarning(w, warnings, notices);
              continue;
            }
            begin();
            if (includeRaw) controller.enqueue({ type: "raw", rawValue: event });
            switch (event.event) {
              case "block_start": {
                close();
                const d = event.data;
                if (d.kind === "tool_call") {
                  open = { kind: d.kind, id: d.tool_use_id, toolName: d.tool_name, input: "" };
                  controller.enqueue({
                    type: "tool-input-start",
                    id: d.tool_use_id,
                    toolName: d.tool_name,
                  });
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
                      runId,
                      chatId: chatId ?? null,
                      cost: event.data.cost,
                      costCurrency: event.data.cost_currency,
                      modelServed: event.data.model_served,
                      compacted: event.data.compaction != null,
                      notices,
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
            }
          }
        } catch (error) {
          begin();
          controller.enqueue({ type: "error", error: toApiError(error, body) });
        }
        begin();
        controller.close();
      },
    });

    return { stream: parts, request: { body } };
  }

  async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    const { stream, warnings, body } = await this.start(options);
    const r = await stream.final().catch((error) => {
      throw toApiError(error, body);
    });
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
    const notices: Notice[] = [];
    for (const w of r.warnings) sortWarning(w, warnings, notices);
    return {
      content,
      finishReason: toFinish(r.stopReason),
      usage: toUsage(r.usage),
      warnings,
      request: { body },
      response: { id: r.runId, modelId: body.model },
      providerMetadata: {
        twigg: {
          runId: r.runId,
          chatId: r.chatId,
          cost: r.cost,
          costCurrency: r.costCurrency,
          notices,
        },
      },
    };
  }
}

/**
 * Which Twigg rewind a useChat request asks for, from the `trigger` and `messageId` it sends.
 * Pass the request's message too: useChat also sends "submit-message" with a `messageId` when it
 * continues a turn after a tool approval or a client-side tool output, and that message is the
 * assistant's, not an edited user message.
 */
export function turnTrigger(request: {
  trigger?: string;
  messageId?: string | null;
  message?: { id: string; role: string };
}): "regenerate" | "edit" | undefined {
  if (request.trigger === "regenerate-message") return "regenerate";
  // sendMessage({ text, messageId }) replaces that user message: an edit.
  if (request.trigger === "submit-message" && request.messageId) {
    const m = request.message;
    if (m && (m.role !== "user" || m.id !== request.messageId)) return undefined;
    return "edit";
  }
  return undefined;
}

/** Attachments this model would refuse, checked against its catalogue limits before sending. */
async function mediaProblems(model: string, input: SubmittedPart[], client: Twigg): Promise<string[]> {
  const prompts = input.filter(
    (p): p is Extract<SubmittedPart, { type: "prompt" }> => p.type === "prompt" && !!p.media?.length,
  );
  if (!prompts.length) return [];
  // Without the catalogue (unknown model, or it failed to load) the API still checks.
  const entry = await findModel(model, client);
  if (!entry) return [];
  return prompts.flatMap((p) => media.check(entry, p.media ?? []));
}

function mediaError(body: Body, problems: string[]): APICallError {
  return new APICallError({
    message:
      `Twigg: ${problems.join("; ")}. Resize or convert the file, or pick a model that accepts ` +
      "it (twigg.models() lists each model's media limits).",
    url: "twigg:media-check",
    requestBodyValues: { ...body, input: "[omitted: attachments]" },
    statusCode: 413,
    isRetryable: false,
    data: { code: "media_rejected", problems },
  });
}

const EFFORT: Record<string, ReasoningEffort | undefined> = {
  none: "off",
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "x_high",
  max: "max",
};

function reasoning(
  override: ReasoningEffort | undefined,
  setting: LanguageModelV4CallOptions["reasoning"],
): Pick<Body, "reasoning_effort"> {
  const effort = override ?? (setting ? EFFORT[setting] : undefined);
  return effort ? { reasoning_effort: effort } : {};
}

function toolChoice(
  choice: LanguageModelV4CallOptions["toolChoice"],
  hasTools: boolean,
): Pick<Body, "tool_choice"> {
  if (!choice || choice.type === "auto") return {};
  if (choice.type === "none") return hasTools ? { tool_choice: "none" } : {};
  if (choice.type === "required") return { tool_choice: "required" };
  return { tool_choice: { type: "tool", name: choice.toolName } };
}

function responseFormat(
  format: LanguageModelV4CallOptions["responseFormat"],
  warnings: SharedV4Warning[],
): Pick<Body, "response_format"> {
  if (format?.type !== "json") return {};
  const schema = format.schema as { type?: unknown } | undefined;
  if (!schema || schema.type !== "object") {
    warnings.push({
      type: "unsupported",
      feature: "responseFormat",
      details: schema
        ? "Twigg needs a JSON schema whose root is an object; the answer is free text."
        : "Twigg needs a JSON schema for JSON output; the answer is free text.",
    });
    return {};
  }
  return {
    response_format: {
      type: "json_schema",
      json_schema: {
        name: (format.name ?? "response").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64),
        schema: format.schema as Record<string, unknown>,
        ...(format.description ? { description: format.description } : {}),
      },
    },
  };
}

type Notice = { code: string; [key: string]: string | number | boolean | null };

/**
 * Twigg reports two kinds of warnings. Ones about something this request asked for (structured
 * output, tool choice, reasoning, media, tool fields) become AI SDK warnings, which the AI SDK
 * logs. The rest are notices about routine work, such as reasoning stripped on a model switch or
 * the model a router chose; they go to `providerMetadata.twigg.notices` instead of the console.
 */
const REQUEST_WARNINGS = new Set([
  "structured_output_unsupported",
  "tool_choice_downgraded",
  "reasoning_cannot_be_disabled",
  "reasoning_effort_clamped",
  "reasoning_not_supported",
  "media_limit_exceeded",
  "media_unsupported",
  "tool_field_dropped",
]);

function sortWarning(
  w: { code: string; [key: string]: unknown },
  warnings: SharedV4Warning[],
  notices: Notice[],
) {
  if (REQUEST_WARNINGS.has(w.code)) {
    warnings.push(toWarning(w));
    return;
  }
  const { source: _source, ...rest } = w;
  notices.push(JSON.parse(JSON.stringify(rest)) as Notice);
}

function toWarning(w: { code: string; source?: string; [key: string]: unknown }): SharedV4Warning {
  const model = typeof w.model === "string" ? w.model : "this model";
  switch (w.code) {
    case "structured_output_unsupported":
      return {
        type: "unsupported",
        feature: "responseFormat",
        details: `${model} has no structured outputs, so the answer is free text.`,
      };
    case "tool_choice_downgraded":
      return {
        type: "compatibility",
        feature: "toolChoice",
        details: `${model} cannot be forced to call a tool; the turn ran with toolChoice "auto".`,
      };
    default: {
      const { code, source: _source, ...rest } = w;
      return { type: "other", message: `Twigg ${code}: ${JSON.stringify(rest)}` };
    }
  }
}

function rewindError(body: Body, why: "stale" | "empty"): APICallError {
  return new APICallError({
    message:
      why === "empty"
        ? "Twigg: this chat has no message to regenerate or edit."
        : "Twigg can only regenerate or edit the latest message, and this one is not it. " +
          "Offer those actions on the last message only, or reload the chat with loadChat().",
    url: "twigg:rewind",
    requestBodyValues: body,
    statusCode: 422,
    isRetryable: false,
    data: { code: "rewind_not_latest" },
  });
}

/** Twigg's errors as the AI SDK's, so retries, onError and UI error states behave as usual. */
function toApiError(error: unknown, body: Body): unknown {
  if (!(error instanceof TwiggError) || error instanceof APICallError) return error;
  const status = error.status;
  const next = error.hint ?? nextStep(status, error.code);
  const message =
    error.code === "rewind_not_latest"
      ? rewindError(body, "stale").message
      : `Twigg: ${error.message}${next ? ` ${next}` : ""}`;
  return new APICallError({
    message,
    url: "https://api.twigg.ai/api/v1/.../responses",
    requestBodyValues: body,
    statusCode: status,
    // The Twigg client already retried 429, 5xx and network failures (honouring Retry-After),
    // so the AI SDK retrying them too would multiply the attempts. It does not retry a busy
    // chat, so that one is left to the AI SDK.
    isRetryable: error.code === "chat_busy",
    data: { code: error.code, hint: error.hint, details: error.details },
    cause: error,
  });
}

/** What to do about an error the API sent without a hint. */
function nextStep(status: number | undefined, code: string): string | undefined {
  if (code === "chat_busy")
    return "Another turn is running on this chat. Wait for it to finish, or stop it, and send again.";
  if (status === undefined) return "Could not reach Twigg. Check the network and try again.";
  if (status === 401) return "Check TWIGG_API_KEY (or the apiKey passed to createTwigg).";
  if (status === 402) return "The organisation's balance is too low. Add credit at twigg.ai, then try again.";
  if (status === 403) return "This API key is not allowed to do that. Check its permissions at twigg.ai.";
  if (status === 409) return "The chat changed under this request. Reload it with loadChat() and try again.";
  if (status === 413) return "The request is too large. Send smaller or fewer attachments.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status >= 500) return "Twigg or the model provider failed. Try again shortly, or pick another model.";
  return undefined;
}

/**
 * Idempotency keys are scoped to the whole organisation, so the chat is part of the key: two
 * chats can hold a message with the same UI id. Keys allow letters, digits and -._~ and are at
 * most 128 characters.
 */
function idempotencyKey(ref: ChatRef, messageId: string, step: number): string {
  const chat = "externalId" in ref ? `x:${ref.externalId}` : `c:${ref.chatId}`;
  const id = messageId.replace(/[^A-Za-z0-9._~-]/g, "_").slice(0, 80);
  return `${id}-${step}.${fnv1a(chat)}`;
}

/** A short, stable hash (64-bit FNV-1a, hex), with no runtime dependencies. */
function fnv1a(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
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
