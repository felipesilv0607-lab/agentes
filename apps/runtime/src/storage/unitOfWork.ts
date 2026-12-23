/**
 * Unit of Work da 5A (ADR 0003 rev. 6, seção 4.2): estágio sem efeitos,
 * validação cruzada, publicação por troca de referências em ordem fixa,
 * restauração na ordem inversa e notificação só após a publicação integral.
 *
 * Condições de correção (seção 4.2): todo o trecho é síncrono (sem `await`,
 * temporizador nem E/S); `publish` nunca chama assinante; a restauração cobre
 * todas as referências trocadas. Se a restauração falhar, o chat entra em
 * falha fechada (todas as rotas de chat → 503 `storage-inconsistent`) até a
 * reinicialização, e `stderr` recebe só o código do motivo.
 *
 * Bloco 7 (ADR 0007, proposta): com journal, a publicação roda DENTRO da
 * transação SQLite que grava as operações da unidade; falha na gravação, na
 * publicação ou no COMMIT → ROLLBACK e restauração da memória (503). Sem journal
 * (padrão), o comportamento é o anterior.
 */

import type { JournalCommitter, JournalOp } from "./journal.ts";

/** Erro de domínio do chat: só um código estável e o status HTTP; nunca texto do usuário. */
export class ChatError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "ChatError";
    this.code = code;
    this.status = status;
  }
}

/** Mudança estagiada de um armazenamento: referências prontas, sem efeito visível até `publish`. */
export interface StagedChange {
  /** Nome estável do armazenamento (ordem e diagnóstico). */
  readonly store: "events" | "plans" | "conversations" | "idempotency";
  /** `rev` do armazenamento no momento do estágio. */
  readonly rev: number;
  /** `rev` atual do armazenamento. */
  currentRev(): number;
  /** Troca as referências do estado pelas preparadas; não aloca, não valida, não faz E/S. */
  publish(): void;
  /** Volta às referências guardadas no estágio. */
  restore(): void;
  /** Operações gravadas no journal quando a unidade é publicada (Bloco 7). */
  readonly journal?: readonly JournalOp[];
}

export const PUBLISH_ORDER: readonly StagedChange["store"][] = Object.freeze(["events", "plans", "conversations", "idempotency"]);

export type FailClosedReason = "restore-failed" | "projection-invariant" | "staged-mismatch";

export interface UnitOfWork {
  /**
   * Publica as mudanças na ordem fixa e, só depois, chama `notify`.
   * `crossValidate` roda antes da publicação (fase 2) e lança `ChatError` para recusar.
   */
  commit(changes: readonly StagedChange[], crossValidate: () => void, notify: () => void): void;
  /** Motivo da falha fechada, ou `null` com o chat em modo normal. */
  failClosedReason(): FailClosedReason | null;
  /** Entra em falha fechada (irreversível até reiniciar). */
  failClosed(reason: FailClosedReason): void;
  /** Lança `storage-inconsistent` se o chat estiver em falha fechada. */
  assertAvailable(): void;
}

export interface UnitOfWorkOptions {
  /** Saída de diagnóstico; recebe só o código do motivo. Padrão: `process.stderr`. */
  writeDiagnostic?: (line: string) => void;
  /** Journal durável (Bloco 7); ausente = só memória. */
  journal?: JournalCommitter;
}

export function createUnitOfWork(options: UnitOfWorkOptions = {}): UnitOfWork {
  const writeDiagnostic = options.writeDiagnostic ?? ((line: string) => process.stderr.write(`${line}\n`));
  const journal = options.journal ?? null;
  let reason: FailClosedReason | null = null;

  const failClosed = (next: FailClosedReason): void => {
    if (reason !== null) return;
    reason = next;
    try {
      writeDiagnostic(`agentes-runtime chat fail-closed: ${next}`);
    } catch {
      // O diagnóstico nunca impede a falha fechada.
    }
  };

  const assertAvailable = (): void => {
    if (reason !== null) throw new ChatError("storage-inconsistent", 503);
  };

  return Object.freeze({
    commit(changes: readonly StagedChange[], crossValidate: () => void, notify: () => void): void {
      assertAvailable();
      const ordered = [...changes].sort((a, b) => PUBLISH_ORDER.indexOf(a.store) - PUBLISH_ORDER.indexOf(b.store));
      if (new Set(ordered.map((change) => change.store)).size !== ordered.length) throw new ChatError("storage-inconsistent", 503);
      // Fase 2: validação cruzada e verificação defensiva de `rev`.
      crossValidate();
      if (ordered.some((change) => change.currentRev() !== change.rev)) throw new ChatError("concurrent-change", 409);
      // Fase 3: publicação; em exceção, restauração na ordem inversa.
      // Só entra na lista o que publicou por completo: `publish` lança antes de alterar o estado,
      // e restaurar quem não publicou poderia apagar estado mais novo.
      const published: StagedChange[] = [];
      const publishAll = (): void => {
        for (const change of ordered) {
          change.publish();
          published.push(change);
        }
      };
      try {
        // Bloco 7: gravação e publicação na mesma transação; COMMIT com falha desfaz as duas.
        if (journal === null) publishAll();
        else journal.commit(ordered.flatMap((change) => change.journal ?? []), publishAll);
      } catch {
        // Cada restauração é tentada mesmo se outra falhar; qualquer falha → falha fechada.
        let restoreFailed = false;
        for (const change of published.reverse()) {
          try {
            change.restore();
          } catch {
            restoreFailed = true;
          }
        }
        if (restoreFailed) failClosed("restore-failed");
        throw new ChatError("storage-inconsistent", 503);
      }
      // Fase 4: notificação; falha de assinante não desfaz a unidade.
      try {
        notify();
      } catch {
        // Assinantes não interferem na unidade publicada.
      }
    },
    failClosedReason: () => reason,
    failClosed,
    assertAvailable,
  });
}
