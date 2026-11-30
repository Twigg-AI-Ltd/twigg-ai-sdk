import type { Twigg } from "@twigg/sdk";

/** Provider prefixes used by the AI Gateway and similar routers, which Twigg names drop. */
const GATEWAY_PREFIXES = new Set(["anthropic", "openai", "google", "xai"]);

const catalogues = new WeakMap<Twigg, Promise<string[]>>();

const normalise = (name: string) => name.toLowerCase().replace(/[._]/g, "-");

/**
 * Turn a gateway-style model id such as `anthropic/claude-sonnet-5.5` into the Twigg catalogue
 * name (`claude-sonnet-5-5`). Twigg names, including ones with their own prefix such as
 * `openrouter/...`, are returned unchanged without a request. The catalogue is fetched once per
 * client.
 */
export async function resolveModelId(modelId: string, client: Twigg): Promise<string> {
  const slash = modelId.indexOf("/");
  if (slash < 0 || !GATEWAY_PREFIXES.has(modelId.slice(0, slash))) return modelId;

  let names = catalogues.get(client);
  if (!names) {
    names = client.models.list().then((models) => models.map((m) => m.name));
    names.catch(() => catalogues.delete(client));
    catalogues.set(client, names);
  }
  const wanted = normalise(modelId.slice(slash + 1));
  const match = (await names).find((name) => !name.includes("/") && normalise(name) === wanted);
  if (!match)
    throw new Error(
      `Twigg: no catalogue model matches "${modelId}". Use a name from twigg.models() or https://twigg.ai/models.`,
    );
  return match;
}
