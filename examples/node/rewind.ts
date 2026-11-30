// Regenerate and edit the latest turn, as useChat's regenerate() and edit do. Needs Twigg API 0.1.7.
import { twigg } from "@twigg/ai-sdk";
import { generateText } from "ai";

const externalId = `rewind-${Date.now()}`;
const say = (text: string, messageId: string, trigger?: "regenerate" | "edit") =>
  generateText({
    model: twigg("gpt-6-luna", { externalId, messageId, trigger }),
    messages: [{ role: "user", content: text }],
  });

console.log("first:      ", (await say("Name a colour. One word.", "m1")).text);
console.log("regenerate: ", (await say("Name a colour. One word.", "m1", "regenerate")).text);
console.log("edit:       ", (await say("Name a fruit. One word.", "m1", "edit")).text);

const history = await twigg.loadChat(externalId);
console.log("stored:", history.map((m) => `${m.role}(${m.id})`).join(" "));

// Only the latest turn can be rewound.
await say("Name an animal. One word.", "m2");
await say("Name a planet.", "m1", "edit").catch((e) => console.log("older message:", e.message));
