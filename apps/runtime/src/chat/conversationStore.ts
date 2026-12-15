/**
 * ConversationStore em memória (ADR 0003 rev. 6, seções 4.2, 6.1, 6.3 e 11):
 * conversas e mensagens com cópia na escrita. O estágio calcula um estado novo
 * inteiro (sem tocar no publicado); `publish` só troca a referência; `restore`
 * volta à anterior. Capacidade: 50 conversas, 500 mensagens por conversa e
 * 2 MiB de texto (mensagens e títulos, em UTF-8). Nada é removido.
 *
 * O texto das conversas fica só aqui: nunca vai ao Event Store, a logs, ao
 * status ou ao snapshot público.
 */

import { CHAT_SCHEMA_VERSION } from "../../../../packages/contracts/src/chat.ts";
import type { ConversationDto, MessageAuthor, MessageDto } from "../../../../packages/contracts/src/chat.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { StagedChange } from "../storage/unitOfWork.ts";

export const MAX_CONVERSATIONS = 50;
export const MAX_MESSAGES_PER_CONVERSATION = 500;
export const MAX_TEXT_BYTES_TOTAL = 2 * 1024 * 1024;

interface ConversationRecord {
  readonly dto: ConversationDto;
}

interface State {
  readonly conversations: ReadonlyMap<string, ConversationRecord>;
  readonly messages: ReadonlyMap<string, readonly MessageDto[]>;
  readonly textBytes: number;
}

export interface StagedConversations extends StagedChange {
  readonly store: "conversations";
}

export interface NewMessage {
  id: string;
  author: MessageAuthor;
  text: string;
  taskId: string | null;
}

export interface ConversationStore {
  /** Estagia uma conversa nova. */
  stageCreate(input: { id: string; title: string | null; createdAt: string }): { staged: StagedConversations; conversation: ConversationDto };
  /** Estagia mensagens (seq consecutivas) e, se houver, a tarefa mais recente. */
  stageAppend(conversationId: string, messages: readonly NewMessage[], at: string): { staged: StagedConversations; messages: MessageDto[] };
  get(conversationId: string): ConversationDto | null;
  /** Mais recentes primeiro (`createdAt` decrescente, desempate por `id`). */
  list(): ConversationDto[];
  /** `seq` crescente; somente da conversa indicada. */
  messages(conversationId: string): MessageDto[];
  /** Mensagem pelo par (conversa, id): nunca de outra conversa. */
  message(conversationId: string, messageId: string): MessageDto | null;
  usage(): { conversations: number; textBytes: number };
  rev(): number;
}

const utf8Bytes = (text: string | null): number => (text === null ? 0 : Buffer.byteLength(text, "utf8"));
const freeze = <T>(value: T): T => Object.freeze(value);

export function createConversationStore(): ConversationStore {
  let state: State = freeze({ conversations: new Map(), messages: new Map(), textBytes: 0 });
  let rev = 0;

  function stage(next: State): StagedConversations {
    const previous = state;
    const stagedRev = rev;
    return freeze({
      store: "conversations" as const,
      rev: stagedRev,
      currentRev: () => rev,
      publish(): void {
        if (rev !== stagedRev || state !== previous) throw new Error("ConversationStore mudou desde o estágio");
        state = next;
        rev = stagedRev + 1;
      },
      restore(): void {
        state = previous;
        rev = stagedRev;
      },
    });
  }

  return freeze({
    stageCreate({ id, title, createdAt }) {
      if (state.conversations.has(id)) throw new ChatError("storage-inconsistent", 503);
      if (state.conversations.size >= MAX_CONVERSATIONS) throw new ChatError("conversation-capacity-exceeded", 503);
      const textBytes = state.textBytes + utf8Bytes(title);
      if (textBytes > MAX_TEXT_BYTES_TOTAL) throw new ChatError("conversation-capacity-exceeded", 503);
      const dto: ConversationDto = freeze({ schemaVersion: CHAT_SCHEMA_VERSION, id, title, createdAt, updatedAt: createdAt, messageCount: 0, lastTaskId: null });
      const conversations = new Map(state.conversations);
      conversations.set(id, freeze({ dto }));
      const messages = new Map(state.messages);
      messages.set(id, freeze([]));
      return { staged: stage(freeze({ conversations, messages, textBytes })), conversation: { ...dto } };
    },

    stageAppend(conversationId, incoming, at) {
      const record = state.conversations.get(conversationId);
      const current = state.messages.get(conversationId);
      if (!record || !current) throw new ChatError("conversation-not-found", 404);
      if (record.dto.messageCount + incoming.length > MAX_MESSAGES_PER_CONVERSATION) throw new ChatError("message-capacity-exceeded", 503);
      const textBytes = incoming.reduce((sum, message) => sum + utf8Bytes(message.text), state.textBytes);
      if (textBytes > MAX_TEXT_BYTES_TOTAL) throw new ChatError("message-capacity-exceeded", 503);
      const lastSeq = current.length === 0 ? 0 : current[current.length - 1]!.seq;
      const created = incoming.map((message, index): MessageDto =>
        freeze({ schemaVersion: CHAT_SCHEMA_VERSION, id: message.id, conversationId, seq: lastSeq + index + 1, author: message.author, text: message.text, createdAt: at, taskId: message.taskId }),
      );
      const lastTaskId = [...incoming].reverse().find((message) => message.taskId !== null)?.taskId ?? record.dto.lastTaskId;
      const dto: ConversationDto = freeze({ ...record.dto, updatedAt: at, messageCount: record.dto.messageCount + created.length, lastTaskId });
      const conversations = new Map(state.conversations);
      conversations.set(conversationId, freeze({ dto }));
      const messages = new Map(state.messages);
      messages.set(conversationId, freeze([...current, ...created]));
      return { staged: stage(freeze({ conversations, messages, textBytes })), messages: created.map((message) => ({ ...message })) };
    },

    get: (conversationId) => {
      const record = state.conversations.get(conversationId);
      return record ? { ...record.dto } : null;
    },

    list: () =>
      [...state.conversations.values()]
        .map((record) => ({ ...record.dto }))
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)),

    messages: (conversationId) => (state.messages.get(conversationId) ?? []).map((message) => ({ ...message })),

    message: (conversationId, messageId) => {
      const found = state.messages.get(conversationId)?.find((message) => message.id === messageId);
      return found ? { ...found } : null;
    },

    usage: () => ({ conversations: state.conversations.size, textBytes: state.textBytes }),
    rev: () => rev,
  });
}
