// @twigg/ai-sdk/provider: Twigg as an AI SDK model provider, for code built on AI SDK Core
// (generateText, streamText, ToolLoopAgent). For chat UIs, the native route in `@twigg/ai-sdk`
// is the recommended integration.
import { NoSuchModelError, type ProviderV4 } from "@ai-sdk/provider";
import { type ClientOptions, Twigg } from "@twigg/sdk";
import { type TwiggChatSettings, TwiggLanguageModel } from "./language-model.js";

export interface TwiggProvider extends Omit<ProviderV4, "languageModel"> {
  /**
   * A model, optionally bound to one chat. `modelId` is a Twigg catalogue name such as
   * `claude-sonnet-5-5`; gateway-style ids such as `anthropic/claude-sonnet-5.5` are matched to
   * the catalogue too. Without a bound chat, pass `providerOptions: { twigg: { chatId } }`.
   */
  (modelId: string, chat?: TwiggChatSettings): TwiggLanguageModel;
  languageModel(modelId: string, chat?: TwiggChatSettings): TwiggLanguageModel;
  /** The model catalogue: names to pass as `modelId`, with labels and limits. */
  models(): ReturnType<Twigg["models"]["list"]>;
  /** The underlying @twigg/sdk client, for history, imports and usage reports. */
  readonly client: Twigg;
}

/** Make a Twigg provider. Options go to the @twigg/sdk client (apiKey, baseURL, ...). */
export function createTwigg(options: ClientOptions = {}): TwiggProvider {
  let client: Twigg | undefined;
  const getClient = () => (client ??= new Twigg(options));
  // The parts of the client options a resumed workflow model can carry (never the key).
  const { baseURL, headers, timeout, maxRetries } = options;
  const clientConfig = JSON.parse(JSON.stringify({ baseURL, headers, timeout, maxRetries }));
  const make = (modelId: string, chat: TwiggChatSettings = {}) =>
    new TwiggLanguageModel(modelId, { chat, client: clientConfig, getClient });
  const provider = make as TwiggProvider;
  Object.assign(provider, { specificationVersion: "v4" });
  provider.languageModel = make;
  provider.embeddingModel = (modelId: string) => {
    throw new NoSuchModelError({ modelId, modelType: "embeddingModel", message: "Twigg has no embedding models." });
  };
  provider.imageModel = (modelId: string) => {
    throw new NoSuchModelError({ modelId, modelType: "imageModel", message: "Twigg has no image models." });
  };
  provider.models = () => getClient().models.list();
  Object.defineProperty(provider, "client", { get: getClient });
  return provider;
}

/** The default provider: reads TWIGG_API_KEY (and TWIGG_BASE_URL) from the environment. */
export const twigg = createTwigg();

export {
  TwiggLanguageModel,
  type TwiggChatSettings,
  type TwiggModelConfig,
  type TwiggProviderOptions,
} from "./language-model.js";
export { resolveModelId } from "./models.js";
