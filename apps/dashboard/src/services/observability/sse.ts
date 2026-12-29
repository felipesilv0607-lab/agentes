/**
 * Leitor incremental de Server-Sent Events para uso com `fetch` + stream
 * (o `EventSource` do navegador não envia cabeçalhos; aqui o token é posto
 * pelo proxy do Vite, mas o leitor também evita depender de `EventSource`).
 *
 * Suporta `event:`, `data:` (várias linhas), comentários (`:`), `retry:` e
 * finais de linha LF, CR ou CRLF. Um bloco sem fim maior que o limite é
 * descartado e sinalizado (proteção contra fluxo malformado).
 */

export interface SseMessage {
  event: string;
  data: string;
}

export const MAX_SSE_BUFFER_CHARS = 1024 * 1024;

export interface SseParser {
  push(chunk: string): void;
}

export function createSseParser(onMessage: (message: SseMessage) => void, onOverflow: () => void = () => undefined): SseParser {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  /** Tamanho acumulado das linhas `data:` do bloco atual (revisão S-04/C-05). */
  let dataChars = 0;

  function reset(): void {
    event = "";
    data = [];
    dataChars = 0;
  }

  function dispatch(): void {
    if (data.length > 0) onMessage({ event: event || "message", data: data.join("\n") });
    reset();
  }

  function line(text: string): void {
    if (text === "") return dispatch();
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") {
      dataChars += value.length + 1;
      data.push(value);
    }
  }

  return {
    push(chunk: string): void {
      buffer += chunk;
      for (;;) {
        const match = /\r\n|\r|\n/.exec(buffer);
        if (!match) break;
        // CR no fim do bloco recebido pode ser a primeira metade de CRLF: espera o próximo pedaço.
        if (match[0] === "\r" && match.index === buffer.length - 1) break;
        line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
        if (dataChars > MAX_SSE_BUFFER_CHARS) break;
      }
      // Limite vale para a linha incompleta E para o bloco em montagem.
      if (buffer.length + dataChars > MAX_SSE_BUFFER_CHARS) {
        buffer = "";
        reset();
        onOverflow();
      }
    },
  };
}
