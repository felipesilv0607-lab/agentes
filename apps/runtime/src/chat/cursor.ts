/**
 * Cursores de paginação do chat (ADR 0003 rev. 6, seção 5.4).
 *
 * Opaco (base64url, até 256 caracteres) e emitido só pelo servidor. Contém só a
 * posição; o escopo (rota, conversa e filtro `state`) entra apenas no HMAC, com
 * uma chave aleatória gerada a cada inicialização (nunca configurada nem
 * gravada). Cursor malformado, adulterado, de outra rota, de outra conversa,
 * com outro `state` ou anterior à reinicialização é recusado (`null`).
 * Síncrono e sem E/S.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isConversationId, isCursor, isTaskId, MAX_CURSOR_LENGTH } from "../../../../packages/contracts/src/chat.ts";

export type CursorRoute = "conversations" | "messages" | "tasks" | "all-tasks";

export interface CursorScope {
  route: CursorRoute;
  /** Conversa da rota, como veio no caminho; `null` nas listagens globais. */
  conversationId: string | null;
  /** Filtro `state`, ou `null` sem filtro. */
  state: string | null;
}

/** Posição: o último item entregue. Tempo + id (ordem decrescente) ou `seq` (crescente). */
export type CursorPosition = { createdAt: string; id: string } | { seq: number };

export interface CursorCodec {
  encode(scope: CursorScope, position: CursorPosition): string;
  decode(scope: CursorScope, cursor: string): CursorPosition | null;
}

/** HMAC-SHA256 em base64url sem preenchimento: sempre 43 caracteres. */
const MAC_LENGTH = 43;
const DOMAIN = "agentes-chat-cursor-v1";
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const b64 = (value: Buffer | string): string => Buffer.from(value).toString("base64url");

function parsePosition(text: string, route: CursorRoute): CursorPosition | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort().join(",");
  const raw = value as Record<string, unknown>;
  if (keys === "s" && Number.isSafeInteger(raw.s) && (raw.s as number) >= 0) return { seq: raw.s as number };
  if (keys === "i,t" && typeof raw.t === "string" && TIMESTAMP.test(raw.t) && typeof raw.i === "string" && (route === "conversations" ? isConversationId(raw.i) : isTaskId(raw.i))) {
    return { createdAt: raw.t, id: raw.i };
  }
  return null;
}

/** `key` só para testes (cursor de "antes da reinicialização" = outra chave). */
export function createCursorCodec(key: Buffer = randomBytes(32)): CursorCodec {
  const secret = Buffer.from(key);
  const mac = (scope: CursorScope, payload: string): string =>
    createHmac("sha256", secret)
      .update(JSON.stringify([DOMAIN, scope.route, scope.conversationId, scope.state, payload]))
      .digest("base64url");

  return Object.freeze({
    encode(scope: CursorScope, position: CursorPosition): string {
      const payload = b64(JSON.stringify("seq" in position ? { s: position.seq } : { t: position.createdAt, i: position.id }));
      const cursor = `${payload}${mac(scope, payload)}`;
      if (cursor.length > MAX_CURSOR_LENGTH) throw new Error("cursor acima do limite");
      return cursor;
    },

    decode(scope: CursorScope, cursor: string): CursorPosition | null {
      if (!isCursor(cursor) || cursor.length <= MAC_LENGTH) return null;
      const payload = cursor.slice(0, -MAC_LENGTH);
      const given = Buffer.from(cursor.slice(-MAC_LENGTH));
      const expected = Buffer.from(mac(scope, payload));
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      // Só base64url canônico: a reconversão precisa reproduzir o texto recebido.
      const bytes = Buffer.from(payload, "base64url");
      if (b64(bytes) !== payload) return null;
      return parsePosition(bytes.toString("utf8"), scope.route);
    },
  });
}
