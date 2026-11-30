// generateText, streamText and structured output on one Twigg chat, switching model each turn.
// Structured output needs Twigg API 0.1.7.
import { twigg } from "@twigg/ai-sdk";
import { generateText, Output, streamText } from "ai";
import { z } from "zod";

const externalId = `basics-${Date.now()}`; // your own id for the conversation

const intro = await generateText({
  model: twigg("claude-haiku-5-5", { externalId }),
  prompt: "My name is Ada and I live in Leeds. Say hello in one sentence.",
});
console.log("claude:", intro.text);

// Only this prompt is sent; Twigg holds the rest of the conversation.
const stream = streamText({
  model: twigg("gpt-6-luna", { externalId }),
  prompt: "Where do I live? One word.",
});
process.stdout.write("gpt: ");
for await (const delta of stream.textStream) process.stdout.write(delta);
console.log();

const { output } = await generateText({
  model: twigg("gemini-3.1-flash-lite", { externalId }),
  output: Output.object({ schema: z.object({ name: z.string(), city: z.string() }) }),
  prompt: "Return what you know about me.",
});
console.log("gemini, structured:", output);
