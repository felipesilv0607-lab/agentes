/**
 * Valor secreto (chave de API). O valor fica em campo privado e só é lido por
 * `reveal()`, no momento de montar o cabeçalho da requisição ao provedor.
 * Serialização, `String()` e `util.inspect`/`console.log` devolvem `[redacted]`.
 */

const REDACTED = "[redacted]";

export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return REDACTED;
  }
}
