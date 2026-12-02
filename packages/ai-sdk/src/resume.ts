// Resuming: useChat({ resume: true }) reconnects to a turn still running after a reload. No Redis:
// Twigg knows which run is live, and stores its answer. Edge-safe.
import { type AnyTool, type HistoryPart, type Twigg, TwiggError } from "@twigg/sdk";
import type { UIMessage, UIMessageChunk } from "ai";
import { callsAwaitingApproval, inNamespace, toUIMessages } from "./history.js";
import { sseResponse } from "./stream.js";

export interface ResumeOptions {
  /** Only resume a chat in this namespace (or below); otherwise answer 204. */
  namespace: string;
  /**
   * The chat's tools, as the route runs them: the resume follows a tool loop through the steps
   * the server runs, marks those calls as the server's, and brings back approval requests.
   */
  tools?: AnyTool[];
  /**
   * How long to wait for the turn, in milliseconds. Default 240 000: below Vercel's longest
   * function duration, so the stream ends with an error the page can show rather than a cut.
   * Set it under your route's `maxDuration`.
   */
  timeout?: number;
  /** Metadata for the resumed message, as `toUIMessageStreamResponse` takes it. */
  messageMetadata?: () => unknown;
}

/**
 * Whether a turn is running on the chat with this id right now, such as one a reload cut off.
 * Pass it as useChat's `resume`, and drop the running turn's partial answer from the messages
 * (`dropRunningAnswer`), since `resumeUIMessageStream` sends it whole. Check it before loading
 * the messages, so a turn that ends in between is not lost.
 */
export async function isChatRunning(twigg: Twigg, id: string, options: { namespace: string }): Promise<boolean> {
  if (!(await inChatNamespace(twigg, id, options.namespace))) return false;
  return (await liveRun(twigg, id)) !== undefined;
}

/** `messages` without a trailing assistant message, the partial answer of a running turn. */
export function dropRunningAnswer<M extends UIMessage>(messages: M[]): M[] {
  return messages.at(-1)?.role === "assistant" ? messages.slice(0, -1) : messages;
}

/**
 * The response for useChat's resume request (`GET /api/chat/[id]/stream`), which useChat sends
 * when the page set `resume` because `isChatRunning`: the turn's answer once it has finished,
 * following a tool loop to its last step, as a UI message stream. A turn that finished between
 * the page and this request is streamed too, since the page dropped its answer. 204 for a chat
 * outside `namespace`, or with no answer at all.
 */
export async function resumeUIMessageStream(
  twigg: Twigg,
  id: string,
  options: ResumeOptions,
): Promise<Response> {
  if (!(await inChatNamespace(twigg, id, options.namespace))) return new Response(null, { status: 204 });
  const live = await liveRun(twigg, id);
  if (!live && !(await latestAnswer(twigg, id, options.tools ?? [])))
    return new Response(null, { status: 204 });
  return sseResponse(resumed(twigg, id, live, options), { heartbeat: 15_000 });
}

async function* resumed(
  twigg: Twigg,
  id: string,
  first: string | undefined,
  options: ResumeOptions,
): AsyncGenerator<UIMessageChunk> {
  const chat = twigg.chatByExternalId(id);
  const deadline = Date.now() + (options.timeout ?? 240_000);
  // A prompt can be stored a moment before its run shows as live: give it time to start.
  const grace = Date.now() + 10_000;
  const tools = new Map((options.tools ?? []).map((t) => [t.name, t]));
  let run = first;
  let interval = 1000;
  let answer: UIMessage | undefined;
  for (;;) {
    while (run) {
      // Wait for this run, backing off from 1 s to 5 s. Keep-alives cover the wait.
      while (!(await runFinished(twigg, run))) {
        if (Date.now() > deadline) {
          yield { type: "start" };
          yield { type: "error", errorText: "Twigg: the answer is taking long. Reload the page later to see it." };
          return;
        }
        await sleep(interval);
        interval = Math.min(interval * 1.5, 5000);
      }
      // Does the loop go on? Only if the next step is the server's: pending calls of tools it
      // runs without asking. Approvals and client-side tools wait for the browser.
      const pending = await chat.pendingToolCalls();
      const serverNext =
        pending.length > 0 &&
        pending.every((call) => {
          const tool = tools.get(call.name);
          return tools.size === 0 || Boolean(tool?.run && !tool.needsApproval);
        });
      run = undefined;
      while (serverNext && !run && Date.now() <= deadline) {
        await sleep(interval);
        run = await liveRun(twigg, id);
        if (!run && (await chat.pendingToolCalls()).length === 0) break;
      }
    }
    answer = await latestAnswer(twigg, id, options.tools ?? []);
    if (answer || Date.now() > grace) break;
    await sleep(1000);
    run = await liveRun(twigg, id);
  }

  // Sent once the answer is known, so it streams into the right message.
  yield { type: "start", ...(answer ? { messageId: answer.id } : {}) };
  if (answer) yield* messageChunks(answer);
  const metadata = options.messageMetadata?.();
  yield { type: "finish", ...(metadata === undefined ? {} : { messageMetadata: metadata }) };
}

async function inChatNamespace(twigg: Twigg, id: string, namespace: string): Promise<boolean> {
  try {
    return inNamespace((await twigg.chats.getByExternalId(id)).namespace, namespace);
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return false;
    throw error;
  }
}

const FINAL = new Set(["succeeded", "failed", "cancelled"]);

/** @internal The customer run in progress on the chat, if any. */
export async function liveRun(twigg: Twigg, id: string): Promise<string | undefined> {
  try {
    for await (const run of twigg.chats.runsByExternalId(id, { limit: 5 })) {
      if (run.origin !== "customer") continue;
      // A run just created may not say "running" yet; one with no end time has not finished.
      const finished = run.completed_at != null || FINAL.has(run.status);
      return run.is_live || run.status === "running" || !finished ? run.id : undefined;
    }
  } catch (error) {
    if (error instanceof TwiggError && error.status === 404) return undefined;
    throw error;
  }
  return undefined;
}

async function runFinished(twigg: Twigg, runId: string): Promise<boolean> {
  const run = await twigg.runs.get(runId);
  return FINAL.has(run.status) || (run.status !== "running" && run.completed_at != null);
}

/** The assistant message answering the chat's last prompt. */
async function latestAnswer(twigg: Twigg, id: string, tools: AnyTool[]): Promise<UIMessage | undefined> {
  const turn: HistoryPart[] = [];
  const query = { limit: 50, include_client_data: true } as const;
  // Newest first, back to the last prompt.
  for await (const part of twigg.chats.historyByExternalId(id, query)) {
    turn.unshift(part);
    if (part.part.type === "prompt") break;
  }
  const awaitingApproval = await callsAwaitingApproval(turn, tools);
  const last = toUIMessages(turn, { tools, awaitingApproval }).at(-1);
  return last?.role === "assistant" ? last : undefined;
}

/** A finished assistant message as the chunks that would have streamed it. */
function* messageChunks(message: UIMessage): Generator<UIMessageChunk> {
  let step = false;
  let n = 0;
  for (const part of message.parts) {
    if (part.type === "step-start") {
      if (step) yield { type: "finish-step" };
      yield { type: "start-step" };
      step = true;
      continue;
    }
    const id = `r${n++}`;
    if (part.type === "text" || part.type === "reasoning") {
      const kind = part.type;
      yield { type: `${kind}-start`, id } as UIMessageChunk;
      yield { type: `${kind}-delta`, id, delta: part.text } as UIMessageChunk;
      yield { type: `${kind}-end`, id } as UIMessageChunk;
    } else if ("toolCallId" in part) {
      const toolName = part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length);
      const server = part.providerExecuted ? { providerExecuted: true } : {};
      yield { type: "tool-input-available", toolCallId: part.toolCallId, toolName, input: part.input, ...server };
      if (part.state === "output-available")
        yield { type: "tool-output-available", toolCallId: part.toolCallId, output: part.output, ...server };
      else if (part.state === "output-error")
        yield { type: "tool-output-error", toolCallId: part.toolCallId, errorText: part.errorText ?? "", ...server };
      else if (part.state === "output-denied") yield { type: "tool-output-denied", toolCallId: part.toolCallId };
      else if (part.state === "approval-requested")
        yield { type: "tool-approval-request", approvalId: part.approval.id, toolCallId: part.toolCallId };
    }
  }
  if (step) yield { type: "finish-step" };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
