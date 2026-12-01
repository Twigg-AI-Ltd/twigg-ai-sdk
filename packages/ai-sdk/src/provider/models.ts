import type { CatalogueModel, Twigg } from "@twigg/sdk";

/** Provider prefixes used by the AI Gateway and similar routers, which Twigg names drop. */
const GATEWAY_PREFIXES = new Set(["anthropic", "openai", "google", "xai"]);

const catalogues = new WeakMap<Twigg, Promise<CatalogueModel[]>>();

/** The model catalogue, fetched once per client. A failed fetch is not cached. */
function catalogue(client: Twigg): Promise<CatalogueModel[]> {
  let models = catalogues.get(client);
  if (!models) {
    models = client.models.list();
    models.catch(() => catalogues.delete(client));
    catalogues.set(client, models);
  }
  return models;
}

/** The catalogue entry for a Twigg model name, or undefined if the catalogue cannot be read. */
export async function findModel(name: string, client: Twigg): Promise<CatalogueModel | undefined> {
  try {
    return (await catalogue(client)).find((m) => m.name === name);
  } catch {
    return undefined;
  }
}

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

  const wanted = normalise(modelId.slice(slash + 1));
  const match = (await catalogue(client)).find(
    (m) => !m.name.includes("/") && normalise(m.name) === wanted,
  );
  if (!match)
    throw new Error(
      `Twigg: no catalogue model matches "${modelId}". Use a name from twigg.models() or https://twigg.ai/models.`,
    );
  return match.name;
}
