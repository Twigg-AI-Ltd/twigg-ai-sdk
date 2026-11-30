import { type ClientOptions, Twigg } from "@twigg/sdk";
import { type TwiggChatSettings, TwiggLanguageModel } from "./language-model.js";

export interface TwiggProvider {
  /** A model bound to one Twigg chat. `modelId` is a Twigg catalogue name. */
  (modelId: string, chat: TwiggChatSettings): TwiggLanguageModel;
  languageModel(modelId: string, chat: TwiggChatSettings): TwiggLanguageModel;
  /** The underlying @twigg/sdk client, for loadChat, imports, usage and the rest. */
  readonly client: Twigg;
}

/** Make a Twigg provider. Options go to the @twigg/sdk client (apiKey, baseURL, ...). */
export function createTwigg(options: ClientOptions = {}): TwiggProvider {
  let client: Twigg | undefined;
  const getClient = () => (client ??= new Twigg(options));
  const make = (modelId: string, chat: TwiggChatSettings = {}) =>
    new TwiggLanguageModel(modelId, chat, getClient);
  const provider = make as TwiggProvider;
  provider.languageModel = make;
  Object.defineProperty(provider, "client", { get: getClient });
  return provider;
}

/** The default provider: reads TWIGG_API_KEY (and TWIGG_BASE_URL) from the environment. */
export const twigg = createTwigg();

export { loadChat, toUIMessages } from "./history.js";
export { TwiggLanguageModel, type TwiggChatSettings, type TwiggProviderOptions } from "./language-model.js";
export { newInput } from "./convert-prompt.js";
