import { type InferUITools, tool } from "ai";
import { z } from "zod";

/** Every chat this app makes lives under one Twigg namespace, so the sidebar can list them. */
export const NAMESPACE = process.env.TWIGG_NAMESPACE ?? "next-chat-demo";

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
