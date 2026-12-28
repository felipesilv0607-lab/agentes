/**
 * Leitura de corpo de resposta com limite de bytes, interrompida assim que o
 * limite é ultrapassado (não depende de `content-length`, que pode faltar em
 * respostas chunked ou comprimidas). Revisão S-05.
 */

/** Prazo de um pedido ao runtime local (corpo incluído): sem ele, um pedido preso trava os botões da tela. */
export const LOCAL_REQUEST_TIMEOUT_MS = 20_000;

export class ResponseTooLargeError extends Error {
  constructor() {
    super("resposta grande demais");
  }
}

export async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new ResponseTooLargeError();
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseTooLargeError();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(all);
}
