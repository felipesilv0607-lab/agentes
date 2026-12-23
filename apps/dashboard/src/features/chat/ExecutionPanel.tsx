import { useEffect, useState } from "react";
import { TERMINAL_STATES } from "../../../../../packages/contracts/src/execution.ts";
import type { ExecutionDto } from "../../../../../packages/contracts/src/execution.ts";
import type { TaskDto } from "../../../../../packages/contracts/src/chat.ts";
import { Icon } from "../../components/Icon";
import { agentCatalog } from "../../data/agentCatalog";
import type { ExecutionClient, ExecutionState } from "../../services/execution/types.ts";
import { formatExecutionDate } from "./executionDates";
import { EXECUTION_REASON_LABELS, EXECUTION_STATE_LABELS, TOOL_LABELS } from "./executionLabels";

const agentName = (agentId: string): string => agentCatalog.find((agent) => agent.id === agentId)?.name ?? agentId;

/** Parâmetros cobertos pelo hash: TODOS visíveis antes de aprovar (SR-1). */
function BindingDetails({ dto }: { dto: ExecutionDto }) {
  const b = dto.binding;
  return (
    <dl className="execution-binding" aria-label="Parâmetros cobertos pela aprovação">
      <dt>Agente</dt><dd>{agentName(b.agentId)}</dd>
      <dt>Versão do código (commit)</dt><dd><code>{b.baseCommit}</code></dd>
      <dt>Impressão digital do plano (hash)</dt><dd><code>{b.planHash}</code></dd>
      <dt>Ferramentas</dt><dd>{b.tools.map((tool) => TOOL_LABELS[tool] ?? tool).join(", ")}</dd>
      <dt>Rede</dt><dd>{b.network === "none" ? "nenhuma" : b.network}</dd>
      <dt>Comandos fixos</dt><dd>{b.commands.length === 0 ? "nenhum (a lista de comandos ainda não foi liberada)" : b.commands.map((argv) => argv.join(" ")).join(" · ")}</dd>
      <dt>Permissões especiais</dt><dd>{b.restrictedGrants.length === 0 ? "nenhuma" : b.restrictedGrants.join(", ")}</dd>
      <dt>Imagem do ambiente isolado (sandbox)</dt><dd><code>{b.imageDigest}</code></dd>
      <dt>Limites do contêiner</dt><dd>{b.limits.cpus} CPU · {b.limits.memoryMiB} MiB · {b.limits.pids} processos · {b.limits.timeoutSeconds} s · cópia do código {b.limits.workspaceMiB} MiB</dd>
      <dt>Orçamento</dt><dd>{b.budget.steps} passos · {b.budget.toolCalls} chamadas · {b.budget.sandboxRounds} rodadas · {Math.round(b.budget.wallClockMs / 60_000)} min · tokens do modelo: {b.budget.modelTokens ?? "nenhum (sem provedor)"}</dd>
      <dt>Impressão digital da aprovação (hash)</dt><dd><code>{dto.bindingHash}</code> <small>(recalculado neste navegador)</small></dd>
    </dl>
  );
}

function Progress({ dto }: { dto: ExecutionDto }) {
  const b = dto.binding.budget;
  return (
    <ul className="execution-usage" aria-label="Consumo do orçamento">
      <li>Passos: {dto.usage.steps}/{b.steps}</li>
      <li>Chamadas: {dto.usage.toolCalls}/{b.toolCalls}</li>
      <li>Rodadas no ambiente isolado: {dto.usage.sandboxRounds}/{b.sandboxRounds}</li>
    </ul>
  );
}

/**
 * Execução de um plano (5B.7). Mostra só o que o runtime confirmou. Aprovar exige o código
 * de uso único do terminal (Z22); com o portão da S20 fechado o runtime responde 423 e a
 * tela diz exatamente isso: nada é executado.
 */
export function ExecutionPanel({ task, state, client }: { task: TaskDto; state: ExecutionState; client: ExecutionClient }) {
  const [code, setCode] = useState("");
  const dto = state.byTask[task.id];
  const error = state.errors[task.id];
  const busy = state.busy !== null;

  const off = state.availability === "disabled" || state.availability === "unavailable";
  useEffect(() => {
    if (!off) void client.load(task.conversationId, task.id);
  }, [client, task.conversationId, task.id, off]);

  if (state.availability === "unavailable") return null;
  if (state.availability === "disabled") {
    return <p className="plan-muted execution-off">Execução desligada no runtime (padrão). Este plano é só uma proposta.</p>;
  }

  const terminal = dto !== undefined && TERMINAL_STATES.has(dto.state);
  // Parada não confirmada: processo ou contêiner podem estar vivos; o runtime recusa novas aprovações (F7).
  const unconfirmed = dto !== undefined && (dto.reason === "stop-unconfirmed" || dto.reason === "sandbox-stop-unconfirmed");
  const canPrepare = task.state === "planned" && (dto === undefined || terminal) && !unconfirmed;
  // F6: só afirma o estado do portão que o runtime informou.
  const gateText = dto === undefined ? "Portão da S20: estado ainda não informado pelo runtime" : dto.executionGate === "open" ? "Portão da S20 aberto pelo runtime" : "Portão da S20 FECHADO: a execução real está bloqueada nesta versão e nada é executado";
  return (
    <section className="execution-panel" aria-label="Execução controlada do plano">
      <header>
        <span className="eyebrow">Execução controlada</span>
        <span className="execution-gate"><Icon name="alert" size={14} /> {gateText}</span>
      </header>

      {/* Região viva SEMPRE montada (F9): o primeiro anúncio de estado é confiável. */}
      <p className="execution-state" role="status" aria-live="polite">
        {dto !== undefined && (
          <>
            <strong className={`execution-state-${dto.state}`}>{EXECUTION_STATE_LABELS[dto.state]}</strong>
            {dto.reason !== null && <> — {EXECUTION_REASON_LABELS[dto.reason]}</>}
            {dto.stopRequested && <> — parada solicitada, aguardando a confirmação do runtime</>}
          </>
        )}
      </p>
      {unconfirmed && (
        <p className="execution-alert" role="alert">
          Atenção: a parada NÃO foi confirmada. O processo do agente ou o contêiner podem continuar vivos. Verifique o computador e reinicie o runtime; até lá, novas aprovações são recusadas.
        </p>
      )}

      {dto !== undefined && (
        <>
          <Progress dto={dto} />
          {dto.state === "awaiting-approval" && (
            <p className="plan-muted">Aprovar até {formatExecutionDate(dto.approveBefore)}. O código de uso único aparece SOMENTE no terminal do runtime.</p>
          )}
          <details open={dto.state === "awaiting-approval"}>
            <summary>Tudo o que a aprovação cobre</summary>
            <BindingDetails dto={dto} />
          </details>
          {dto.result !== null && (
            <p className="execution-result">
              Resultado validado: {dto.result.changedFiles} arquivo(s) alterado(s) na cópia isolada do código, {dto.result.violations} violação(ões). Nada foi aplicado ao repositório (a aplicação do patch é manual e ainda não está liberada).
            </p>
          )}
          <details>
            <summary>Histórico ({dto.history.length})</summary>
            <ol className="execution-history">
              {dto.history.map((entry, index) => (
                <li key={`${entry.at}-${index}`}>{formatExecutionDate(entry.at, { seconds: true })} · {EXECUTION_STATE_LABELS[entry.state]}{entry.reason !== null ? ` (${EXECUTION_REASON_LABELS[entry.reason]})` : ""}</li>
              ))}
            </ol>
          </details>
        </>
      )}

      {error !== undefined && <p className="notice tone-error" role="alert"><Icon name="alert" size={14} />{error}</p>}

      <footer className="execution-actions">
        {canPrepare &&
          task.agentIds.map((agentId) => (
            <button key={agentId} type="button" className="button-secondary" disabled={busy} onClick={() => void client.prepare(task.conversationId, task.id, agentId)}>
              Preparar execução — {agentName(agentId)}
            </button>
          ))}
        {dto?.state === "awaiting-approval" && (
          <form
            className="execution-approve"
            onSubmit={(event) => {
              event.preventDefault();
              const typed = code;
              setCode("");
              void client.approve(task.id, typed);
            }}
          >
            <label>
              Código do terminal
              <input value={code} onChange={(event) => setCode(event.target.value)} maxLength={8} autoComplete="off" spellCheck={false} inputMode="text" />
            </label>
            <button type="submit" disabled={busy || code.trim().length !== 8}>Conferir e aprovar</button>
          </form>
        )}
        {dto !== undefined && !terminal && !dto.stopRequested && (
          <button type="button" className="button-secondary" disabled={busy} onClick={() => void client.cancel(task.id)}>
            Cancelar execução
          </button>
        )}
      </footer>
    </section>
  );
}
