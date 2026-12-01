// A Twigg run as the AI SDK's UI message stream, the protocol useChat reads. Edge-safe.
import {
  type AnyTool,
  type ResponseResult,
  type ResponseStream,
  type StreamEvent,
  type ToolRunEvent,
  ToolRunner,
  type Usage,
} from "@twigg/sdk";
import type { UIMessageChunk } from "ai";
import { describeError } from "./errors.js";
import type { TwiggChatRequest } from "./request.js";

type FinishReason = Extract<UIMessageChunk, { type: "finish" }>["finishReason"];

/** What a finished run cost and who answered, for message metadata. */
export interface RunSummary {
  /** The model the provider reports serving the last turn (its own identifier). */
  modelServed: string | null;
  /** Total cost of every turn in the run, as a number; null while any is unsettled. */
  cost: number | null;
  costCurrency: string | null;
  usage: Usage | null;
  /** Twigg's stop reason, including the tool loop's `awaiting_approval` and friends. */
  stopReason: string;
  /** The run id of each turn, in order. */
  runIds: string[];
}

export interface UIMessageStreamOptions {
  /**
   * The request `readChatRequest` returned: the answer streams into its `replyId`, and its
   * tools tell server-run calls from the browser's.
   */
  chat?: Pick<TwiggChatRequest, "replyId" | "tools">;
  /** The assistant message the answer streams into, when not passing `chat`. */
  messageId?: string;
  /** The turn's tools, when not passing `chat`. */
  tools?: AnyTool[];
  /**
   * Metadata attached to the message when the run finishes. Defaults to
   * `{ model, cost, costCurrency }` from the run. Return undefined for none.
   */
  messageMetadata?: (summary: RunSummary) => unknown;
  /** The text the UI shows for an error. Defaults to Twigg's message plus what to do next. */
  onError?: (error: unknown) => string;
  /**
   * Keeps the function alive until a tool loop ends, even when the browser goes away: your
   * tools run in this function, and the loop's answer is stored for the next load. On Next.js
   * pass `after` from `next/server`; elsewhere your platform's `waitUntil`.
   */
  waitUntil?: (promise: Promise<unknown>) => void;
}

/**
 * A Twigg tool loop (`runTools...`) or single turn (`responses.create...`) as a stream of UI
 * message chunks: text, reasoning, tool input and output, approval requests, a step per turn,
 * cost and model in the finish metadata, and errors as `error` chunks.
 */
export function toUIMessageStream(
  run: ToolRunner | ResponseStream,
  options: UIMessageStreamOptions = {},
): ReadableStream<UIMessageChunk> {
  if (options.waitUntil && run instanceof ToolRunner)
    options.waitUntil(run.final().catch(() => undefined));
  return fromGenerator(chunks(run, options));
}

/** `toUIMessageStream` as a `Response` with the headers useChat expects. */
export function toUIMessageStreamResponse(
  run: ToolRunner | ResponseStream,
  options: UIMessageStreamOptions & { headers?: HeadersInit; status?: number } = {},
): Response {
  return sseResponse(toUIMessageStream(run, options), options);
}

/**
 * @internal UI message chunks as a server-sent-events response in the AI SDK's protocol. With
 * `heartbeat`, a comment line is written whenever no chunk came for that many milliseconds, so
 * idle proxies keep the connection open; SSE readers skip comments.
 */
export function sseResponse(
  chunks: ReadableStream<UIMessageChunk> | AsyncGenerator<UIMessageChunk>,
  init: { headers?: HeadersInit; status?: number; heartbeat?: number } = {},
): Response {
  const source =
    chunks instanceof ReadableStream
      ? (() => {
          const reader = chunks.getReader();
          return { next: () => reader.read(), cancel: () => reader.cancel() };
        })()
      : { next: () => chunks.next(), cancel: () => chunks.return(undefined) };
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = source.next();
      for (;;) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const beat = init.heartbeat
          ? new Promise<"beat">((resolve) => {
              timer = setTimeout(() => resolve("beat"), init.heartbeat);
            })
          : undefined;
        const result = await (beat ? Promise.race([next, beat]) : next);
        clearTimeout(timer);
        if (result === "beat") {
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
          continue;
        }
        if (result.done) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } else {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(result.value)}\n\n`));
        }
        return;
      }
    },
    async cancel() {
      await source.cancel();
    },
  });
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(UI_MESSAGE_STREAM_HEADERS))
    if (!headers.has(name)) headers.set(name, value);
  return new Response(body, { status: init.status ?? 200, headers });
}

function fromGenerator<T>(source: AsyncGenerator<T>): ReadableStream<T> {
  return new ReadableStream<T>({
    async pull(controller) {
      const { value, done } = await source.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await source.return(undefined);
    },
  });
}

const UI_MESSAGE_STREAM_HEADERS = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no",
};

/** One streamed block of a turn, as far as it got. */
interface Block {
  kind: string;
  id: string;
  toolName?: string;
  /** For a tool call: whether the tool runs on the server with no approval. */
  onServer?: boolean;
  text: string;
  closed: boolean;
}

async function* chunks(
  run: ToolRunner | ResponseStream,
  options: UIMessageStreamOptions,
): AsyncGenerator<UIMessageChunk> {
  const onError = options.onError ?? describeError;
  const messageId = options.chat?.replyId ?? options.messageId;
  yield { type: "start", ...(messageId ? { messageId } : {}) };
  // A call to a tool that runs here with no approval is the server's (`providerExecuted`), so
  // useChat's `sendAutomaticallyWhen` waits only for the browser's calls and approvals.
  const tools = new Map((options.chat?.tools ?? options.tools ?? []).map((t) => [t.name, t]));
  const onServer = (name: string) => {
    const tool = tools.get(name);
    return Boolean(tool?.run && !tool.needsApproval);
  };

  const summary: RunSummary = {
    modelServed: null,
    cost: 0,
    costCurrency: null,
    usage: null,
    stopReason: "end_turn",
    runIds: [],
  };
  let turn = -1;
  let blocks: Block[] = [];
  let open: Block | undefined;
  let stepOpen = false;

  const startTurn = function* (): Generator<UIMessageChunk> {
    if (stepOpen) yield { type: "finish-step" };
    turn++;
    blocks = [];
    open = undefined;
    stepOpen = true;
    yield { type: "start-step" };
  };
  const close = function* (): Generator<UIMessageChunk> {
    const b = open;
    if (!b) return;
    open = undefined;
    b.closed = true;
    yield* endBlock(b);
  };
  /** A recovered turn has no `run` or `done` event: take its numbers from the result. */
  const addResult = (r: ResponseResult) => {
    if (!summary.runIds.includes(r.runId)) summary.runIds.push(r.runId);
    summary.modelServed = r.modelServed ?? summary.modelServed;
    summary.costCurrency = r.costCurrency ?? summary.costCurrency;
    summary.cost = r.cost === null || summary.cost === null ? null : summary.cost + Number(r.cost);
    summary.usage = r.usage;
    summary.stopReason = r.stopReason;
  };

  /** One Twigg stream event of the current turn. */
  const onEvent = function* (event: StreamEvent): Generator<UIMessageChunk> {
    switch (event.event) {
      case "block_start": {
        yield* close();
        const d = event.data;
        if (d.kind === "tool_call") {
          open = {
            kind: d.kind,
            id: d.tool_use_id,
            toolName: d.tool_name,
            onServer: onServer(d.tool_name),
            text: "",
            closed: false,
          };
          yield {
            type: "tool-input-start",
            toolCallId: d.tool_use_id,
            toolName: d.tool_name,
            ...(onServer(d.tool_name) ? { providerExecuted: true } : {}),
          };
        } else {
          open = { kind: d.kind, id: `${turn}-${blocks.length}`, text: "", closed: false };
          yield { type: d.kind === "reasoning" ? "reasoning-start" : "text-start", id: open.id };
        }
        blocks.push(open);
        break;
      }
      case "delta": {
        const b = open;
        if (!b) break;
        b.text += event.data.text;
        if (b.kind === "tool_call")
          yield { type: "tool-input-delta", toolCallId: b.id, inputTextDelta: event.data.text };
        else
          yield {
            type: b.kind === "reasoning" ? "reasoning-delta" : "text-delta",
            id: b.id,
            delta: event.data.text,
          };
        break;
      }
      case "block_stop":
        yield* close();
        break;
      case "compacting":
        yield {
          type: "data-twigg-compacting",
          data: { blocks: event.data.blocks, inProgressElsewhere: event.data.in_progress_elsewhere },
          transient: true,
        } as UIMessageChunk;
        break;
      case "recovered": {
        // The connection dropped and the SDK rebuilt the turn from history: send what the
        // browser has not seen yet.
        const result = event.data;
        for (const [i, block] of result.blocks.entries()) {
          const seen = blocks[i];
          if (seen?.closed) continue;
          if (block.type === "tool_call") {
            if (!seen)
              yield {
                type: "tool-input-start",
                toolCallId: block.call.id,
                toolName: block.call.name,
                ...(onServer(block.call.name) ? { providerExecuted: true } : {}),
              };
            if (seen) seen.closed = true;
            if (open === seen) open = undefined;
            yield toolInput(block.call.id, block.call.name, block.call.rawInput, onServer(block.call.name));
            continue;
          }
          if (block.type !== "text" && block.type !== "reasoning" && block.type !== "refusal") continue;
          const kind = block.type === "reasoning" ? "reasoning" : "text";
          const b = seen ?? { kind, id: `${turn}-${i}`, text: "", closed: false };
          if (!seen) {
            blocks[i] = b;
            yield { type: kind === "reasoning" ? "reasoning-start" : "text-start", id: b.id };
          }
          const rest = block.text.slice(b.text.length);
          if (rest)
            yield { type: kind === "reasoning" ? "reasoning-delta" : "text-delta", id: b.id, delta: rest };
          b.text = block.text;
          b.closed = true;
          if (open === b) open = undefined;
          yield* endBlock(b);
        }
        addResult(result);
        break;
      }
      case "run":
        summary.runIds.push(event.data.run_id);
        break;
      case "done": {
        yield* close();
        const d = event.data;
        summary.modelServed = d.model_served ?? summary.modelServed;
        summary.costCurrency = d.cost_currency ?? summary.costCurrency;
        summary.cost = d.cost === null || summary.cost === null ? null : summary.cost + Number(d.cost);
        summary.usage = d.usage;
        summary.stopReason = d.stop_reason;
        break;
      }
    }
  };

  try {
    if (run instanceof ToolRunner) {
      for await (const e of run as AsyncIterable<ToolRunEvent>) {
        if (e.type === "turn") yield* startTurn();
        else if (e.type === "event") yield* onEvent(e.event);
        else if (e.type === "tool_result") {
          const r = e.result;
          // It ran (or was refused) here, on the server.
          if (e.denied) yield { type: "tool-output-denied", toolCallId: r.tool_use_id };
          else if (r.is_error)
            yield { type: "tool-output-error", toolCallId: r.tool_use_id, errorText: r.text ?? "", providerExecuted: true };
          else
            yield {
              type: "tool-output-available",
              toolCallId: r.tool_use_id,
              output: parseJson(r.text ?? ""),
              providerExecuted: true,
            };
        } else if (e.type === "approval_request") {
          for (const call of e.calls)
            yield { type: "tool-approval-request", approvalId: call.id, toolCallId: call.id };
        }
      }
      const outcome = await run.final();
      summary.stopReason = outcome.stopReason;
    } else {
      yield* startTurn();
      for await (const event of run) yield* onEvent(event);
      await run.final(); // Surfaces a failure the events did not.
    }
    yield* close();
    if (stepOpen) yield { type: "finish-step" };
    const metadata = (options.messageMetadata ?? defaultMetadata)(summary);
    yield {
      type: "finish",
      finishReason: finishReason(summary.stopReason),
      ...(metadata === undefined ? {} : { messageMetadata: metadata }),
    };
  } catch (error) {
    yield* close();
    if (isAbort(error)) {
      yield { type: "abort" };
      return;
    }
    yield { type: "error", errorText: onError(error) };
  }
}

function* endBlock(b: Block): Generator<UIMessageChunk> {
  if (b.kind === "tool_call") yield toolInput(b.id, b.toolName ?? "", b.text, b.onServer);
  else yield { type: b.kind === "reasoning" ? "reasoning-end" : "text-end", id: b.id };
}

/** The end of a tool call's input: available when it parses, an input error when it does not. */
function toolInput(toolCallId: string, toolName: string, raw: string, onServer = false): UIMessageChunk {
  const server = onServer ? { providerExecuted: true } : {};
  try {
    return { type: "tool-input-available", toolCallId, toolName, input: JSON.parse(raw === "" ? "{}" : raw), ...server };
  } catch (error) {
    return {
      type: "tool-input-error",
      toolCallId,
      toolName,
      input: raw,
      errorText: `The arguments were not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      ...server,
    };
  }
}

function defaultMetadata(summary: RunSummary) {
  return { model: summary.modelServed, cost: summary.cost, costCurrency: summary.costCurrency };
}

function finishReason(stopReason: string): FinishReason {
  switch (stopReason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "tool_use":
    case "awaiting_approval":
    case "unhandled_tool_calls":
      return "tool-calls";
    case "max_tokens":
      return "length";
    case "refusal":
      return "content-filter";
    case "aborted":
      return "interrupted";
    default:
      return "other";
  }
}

function isAbort(error: unknown): boolean {
  return (error instanceof Error || error instanceof DOMException) && error.name === "AbortError";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
