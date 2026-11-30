import "server-only";
import { namespace } from "@twigg/ai-sdk";
import { type InferUITools, tool } from "ai";
import { cookies } from "next/headers";
import { z } from "zod";

/** This visitor's namespace. Their chats are created, listed and read only inside it. */
export async function userNamespace(): Promise<string> {
  const uid = (await cookies()).get("uid")?.value;
  if (!uid) throw new Error("no uid cookie; proxy.ts sets it");
  return namespace(process.env.TWIGG_NAMESPACE ?? "next-chat-demo", "u", uid);
}

export const tools = {
  weather: tool({
    description: "Current weather for a city",
    inputSchema: z.object({ city: z.string() }),
    // A stand-in for a real API, so the demo needs no extra keys.
    execute: async ({ city }) => {
      const seed = [...city.toLowerCase()].reduce((n, c) => n + c.charCodeAt(0), 0);
      return { city, celsius: (seed % 30) + 2, sky: ["sunny", "cloudy", "rain"][seed % 3] };
    },
  }),
};

export type ChatTools = InferUITools<typeof tools>;
