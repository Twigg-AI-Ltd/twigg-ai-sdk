import { NoSuchModelError, type ProviderV4 } from "@ai-sdk/provider";
import { type ClientOptions, type ImportResult, type OpenChatRequest, Twigg } from "@twigg/sdk";
import type { UIMessage } from "ai";
import {
  type ChatListItem,
  type ChatTarget,
  type LoadChatOptions,
  listChats,
  loadChat,
} from "./history.js";
import { importChat } from "./import.js";
import { type TwiggChatSettings, TwiggLanguageModel } from "./language-model.js";

export interface TwiggProvider extends Omit<ProviderV4, "languageModel"> {
  /**
   * A model bound to one Twigg chat. `modelId` is a Twigg catalogue name such as
   * `claude-sonnet-5-5`; gateway-style ids such as `anthropic/claude-sonnet-5.5` are matched to
   * the catalogue too.
   */
  (modelId: string, chat?: TwiggChatSettings): TwiggLanguageModel;
  languageModel(modelId: string, chat?: TwiggChatSettings): TwiggLanguageModel;
  /** A chat as `UIMessage[]` for useChat. A string is your own (external) chat id. */
  loadChat(target: ChatTarget, options?: Omit<LoadChatOptions, "client">): Promise<UIMessage[]>;
  /** The chats in a namespace, newest first. */
  listChats(options?: { namespace?: string; limit?: number }): Promise<ChatListItem[]>;
  /** Move an existing conversation (UIMessage[]) into an empty Twigg chat. */
  importChat(
    externalId: string,
    messages: UIMessage[],
    options?: { chat?: OpenChatRequest },
  ): Promise<ImportResult>;
  /** The model catalogue: names to pass as `modelId`, with labels and limits. */
  models(): ReturnType<Twigg["models"]["list"]>;
  /** The underlying @twigg/sdk client, for imports, usage reports and namespace configuration. */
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
  provider.importChat = (externalId, messages, opts = {}) =>
    importChat(externalId, messages, { ...opts, client: getClient() });
  provider.loadChat = (target, opts = {}) => loadChat(target, { ...opts, client: getClient() });
  provider.listChats = (opts = {}) => listChats({ ...opts, client: getClient() });
  provider.models = () => getClient().models.list();
  Object.defineProperty(provider, "client", { get: getClient });
  return provider;
}

/** The default provider: reads TWIGG_API_KEY (and TWIGG_BASE_URL) from the environment. */
export const twigg = createTwigg();

export {
  type ChatListItem,
  type ChatTarget,
  type LoadChatOptions,
  listChats,
  loadChat,
  namespace,
  replyId,
  toUIMessages,
} from "./history.js";
export {
  TwiggLanguageModel,
  turnTrigger,
  type TwiggChatSettings,
  type TwiggModelConfig,
  type TwiggProviderOptions,
} from "./language-model.js";
export { newInput } from "./convert-prompt.js";
export { IMPORT_LIMIT, importChat, toImportParts } from "./import.js";
export { resolveModelId } from "./models.js";
