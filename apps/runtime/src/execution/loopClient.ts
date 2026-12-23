/**
 * Cliente do protocolo do laço — lado do PROCESSO FILHO (ADR 0004 rev. 2, Z19; 5B.4).
 *
 * Usado pelo programa do laço (nenhum programa de produção existe enquanto o portão
 * da S20 estiver fechado; os testes usam um programa determinístico). O filho:
 * - recebe `start`/`tool-result`/`cancel` em linhas JSON pelo stdin;
 * - envia `tool-request`/`step`/`done` em linhas JSON pelo stdout;
 * - encerra quando o stdin fecha (runtime morreu ou cancelou: sem órfão);
 * - recebe resultados de ferramenta como dado NÃO confiável (SR-3): o campo
 *   `untrusted: true` acompanha todo resultado.
 */

export interface ToolResult {
  readonly ok: boolean;
  readonly data: string;
  readonly untrusted: true;
}

export interface LoopClient {
  /** Resolve com o `start` do runtime. */
  readonly started: Promise<{ readonly executionId: string; readonly bindingHash: string }>;
  requestTool(tool: string, args: Readonly<Record<string, string>>): Promise<ToolResult>;
  step(summary: string): void;
  done(reason: "finished" | "gave-up"): void;
}

let counter = 0;
const callId = (): string => `call_${(++counter).toString(16).padStart(16, "0")}`;

/** `input`/`output`/`exit` injetáveis para teste; por padrão, stdin, stdout e encerramento do processo. */
export function connectLoop(io: {
  readonly onLine: (listener: (line: string) => void) => void;
  readonly onClose: (listener: () => void) => void;
  readonly write: (line: string) => void;
  readonly exit: (code: number) => void;
}): LoopClient {
  const pending = new Map<string, (result: ToolResult) => void>();
  let resolveStart: (value: { executionId: string; bindingHash: string }) => void = () => {};
  const started = new Promise<{ executionId: string; bindingHash: string }>((resolve) => {
    resolveStart = resolve;
  });
  io.onLine((line) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return io.exit(3);
    }
    if (message.type === "start" && typeof message.executionId === "string" && typeof message.bindingHash === "string") {
      resolveStart({ executionId: message.executionId, bindingHash: message.bindingHash });
    } else if (message.type === "tool-result" && typeof message.callId === "string") {
      const resolve = pending.get(message.callId);
      pending.delete(message.callId);
      resolve?.({ ok: message.ok === true, data: typeof message.data === "string" ? message.data : "", untrusted: true });
    } else if (message.type === "cancel") {
      io.exit(0);
    }
  });
  // Runtime morreu ou fechou o canal: o filho não continua sozinho.
  io.onClose(() => io.exit(0));
  const send = (message: unknown): void => io.write(`${JSON.stringify(message)}\n`);
  return Object.freeze({
    started,
    requestTool(tool: string, args: Readonly<Record<string, string>>): Promise<ToolResult> {
      const id = callId();
      return new Promise<ToolResult>((resolve) => {
        pending.set(id, resolve);
        send({ type: "tool-request", callId: id, tool, args });
      });
    },
    step: (summary: string) => send({ type: "step", summary }),
    done: (reason: "finished" | "gave-up") => send({ type: "done", reason }),
  });
}
