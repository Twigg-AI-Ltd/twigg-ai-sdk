import { type ClientOptions, Twigg } from "@twigg/sdk";
import type { UIMessage } from "ai";
import {
  type ChatListItem,
  type ChatTarget,
  type LoadChatOptions,
  listChats,
  loadChat,
} from "./history.js";
import { type TwiggChatSettings, TwiggLanguageModel } from "./language-model.js";

export interface TwiggProvider {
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
  /** The model catalogue: names to pass as `modelId`, with labels and limits. */
  models(): ReturnType<Twigg["models"]["list"]>;
  /** The underlying @twigg/sdk client, for imports, usage reports and namespace configuration. */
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
  type TwiggProviderOptions,
} from "./language-model.js";
export { newInput } from "./convert-prompt.js";
export { resolveModelId } from "./models.js";
