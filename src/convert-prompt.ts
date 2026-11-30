import type {
  LanguageModelV4FunctionTool,
  LanguageModelV4Prompt,
  LanguageModelV4ProviderTool,
  LanguageModelV4ToolResultOutput,
  SharedV4Warning,
} from "@ai-sdk/provider";
import type { SubmittedPart, ToolDefinition } from "@twigg/sdk";

/**
 * Twigg already holds everything up to the model's last turn, so only what came after the last
 * assistant message is new: the user's prompt on a fresh turn, or tool results inside a tool
 * loop. Everything before it is ignored, which is why the client may send the whole history or
 * just the last message and get the same result.
 */
export function newInput(prompt: LanguageModelV4Prompt): {
  input: SubmittedPart[];
  system: string | undefined;
  warnings: SharedV4Warning[];
} {
  const warnings: SharedV4Warning[] = [];
  const system = prompt
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  let start = 0;
  for (let i = prompt.length - 1; i >= 0; i--) {
    if (prompt[i].role === "assistant") {
      start = i + 1;
      break;
    }
  }

  const input: SubmittedPart[] = [];
  for (const message of prompt.slice(start)) {
    if (message.role === "user") {
      const text = message.content
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("\n");
      if (message.content.some((p) => p.type === "file"))
        warnings.push({ type: "unsupported", feature: "file parts", details: "not sent yet" });
      if (text) input.push({ type: "prompt", text });
    } else if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type !== "tool-result") {
          warnings.push({ type: "unsupported", feature: part.type });
          continue;
        }
        const { text, isError } = outputText(part.output);
        input.push({
          type: "tool_result",
          tool_use_id: part.toolCallId,
          tool_name: part.toolName,
          text,
          is_error: isError,
        });
      }
    }
  }

  return { input, system: system || undefined, warnings };
}

function outputText(output: LanguageModelV4ToolResultOutput): { text: string; isError: boolean } {
  switch (output.type) {
    case "text":
      return { text: output.value, isError: false };
    case "json":
      return { text: JSON.stringify(output.value), isError: false };
    case "error-text":
      return { text: output.value, isError: true };
    case "error-json":
      return { text: JSON.stringify(output.value), isError: true };
    case "execution-denied":
      return { text: `Execution denied${output.reason ? `: ${output.reason}` : ""}`, isError: true };
    default:
      // "content": keep the text items; media in tool results is not mapped yet.
      return {
        text: (output as { value: Array<{ type: string; text?: string }> }).value
          .filter((v) => v.type === "text")
          .map((v) => v.text)
          .join("\n"),
        isError: false,
      };
  }
}

export function toTools(
  tools: Array<LanguageModelV4FunctionTool | LanguageModelV4ProviderTool> | undefined,
  warnings: SharedV4Warning[],
): ToolDefinition[] | undefined {
  if (!tools?.length) return undefined;
  const out: ToolDefinition[] = [];
  for (const tool of tools) {
    if (tool.type !== "function") {
      warnings.push({ type: "unsupported", feature: `provider tool ${tool.id}` });
      continue;
    }
    out.push({
      name: tool.name,
      description: tool.description ?? null,
      input_schema: tool.inputSchema as Record<string, unknown>,
      ...(tool.strict !== undefined ? { strict: tool.strict } : {}),
    });
  }
  return out;
}
