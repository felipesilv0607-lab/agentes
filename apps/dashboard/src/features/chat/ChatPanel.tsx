import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { MAX_TEXT_CODE_POINTS } from "../../../../../packages/contracts/src/chat.ts";
import type { MessageDto, TaskState } from "../../../../../packages/contracts/src/chat.ts";
import { Icon } from "../../components/Icon";
import { SourceBadge } from "../../components/SourceBadge";
import { agentCatalog } from "../../data/agentCatalog";
import { formatDateTime } from "../../services/observability/mapping.ts";
import { chatProvider } from "../../services/chat/selectChatProvider.ts";
import { conversationLabel } from "../../services/chat/types.ts";
import type { ChatState } from "../../services/chat/types.ts";
import type { ExecutionClient, ExecutionState } from "../../services/execution/types.ts";
import { ExecutionPanel } from "./ExecutionPanel";
import { PlanCard } from "./PlanCard";
import { DEMO_SEAL, TASK_STATE_LABELS } from "./labels";
import "./ChatPanel.css";

const AVAILABILITY_COPY: Record<ChatState["availability"], { tone: "warning" | "danger" | null; text: string } | null> = {
  available: null,
  connecting: { tone: null, text: "Carregando o chat..." },
  disabled: {
    tone: "warning",
    text: "O chat está desligado no runtime (padrão seguro). Para testar localmente, ligue o chat no runtime e no dashboard, com um token de escrita distinto do de leitura (README, seção do chat).",
  },
  offline: { tone: "danger", text: "Runtime local indisponível ou chat em falha fechada. As conversas aparecem de novo quando ele voltar." },
  unavailable: {
    tone: "warning",
    text: "O chat não existe nesta versão publicada: ele só funciona localmente, com o runtime na própria máquina. Nada do chat é publicado.",
  },
  "load-failed": { tone: "danger", text: "Falha ao carregar o chat neste navegador. Recarregue a página." },
};

const TASK_FILTERS: Array<{ id: "all" | TaskState; label: string }> = [
  { id: "all", label: "Todos os estados" },
  { id: "planned", label: "Planejados" },
  { id: "cancelled", label: "Cancelados" },
];

function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function agentName(agentId: string): string {
  return agentCatalog.find((agent) => agent.id === agentId)?.name ?? agentId;
}

function MessageBubble({ message, sourceLabel }: { message: MessageDto; sourceLabel: string }) {
  const mine = message.author === "user";
  return (
    <li className={`chat-message ${mine ? "is-user" : "is-orchestrator"}`}>
      <span className="chat-message-meta">
        {mine ? (
          <strong>Você <span className="chat-seal">{sourceLabel}</span></strong>
        ) : (
          <strong>Orquestrador <span className="chat-seal is-system">Orquestrador · sistema</span></strong>
        )}
        <time dateTime={message.createdAt}>{formatDateTime(message.createdAt)}</time>
      </span>
      {/* Texto puro: o React escapa; nada de HTML, Markdown ou links automáticos. */}
      <p className="chat-message-text">{message.text}</p>
    </li>
  );
}

/**
 * Tela de conversas (ADR 0003, seção 10). O orquestrador é um componente determinístico de
 * planejamento, não um agente: ele só propõe quais dos nove agentes fariam cada passo.
 */
/** Alvo de foco para "a conversa que for criada". */
const NEW_CONVERSATION = "#nova";

/** `execution`: só a fonte LOCAL (5B.7); ausente, o chat continua só de planejamento. */
export function ChatPanel({ chat, execution }: { chat: ChatState; execution?: { state: ExecutionState; client: ExecutionClient } }) {
  // Rascunho por conversa (N10): texto pensado para A nunca é enviado em B.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = chat.activeConversationId ?? "";
  const draft = drafts[draftKey] ?? "";
  // Foco só depois de uma ação explícita (criar ou escolher conversa), nunca ao abrir a aba (N9).
  // Foco pedido para uma conversa específica (ou para a que for criada); limpo se a ação não mudar
  // a conversa aberta, para uma troca posterior não pedida nunca mover o foco (N9; 3ª revisão, B8).
  const focusTarget = useRef<string | null>(null);
  const [filter, setFilter] = useState<"all" | TaskState>("all");
  const [scope, setScope] = useState<"conversation" | "all">("conversation");
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const available = chat.availability === "available";
  const availabilityCopy = AVAILABILITY_COPY[chat.availability];
  const draftLength = codePoints(draft);
  const tooLong = draftLength > MAX_TEXT_CODE_POINTS;
  const activeConversation = chat.conversations.find((item) => item.id === chat.activeConversationId) ?? null;
  const sourceLabel = chat.kind === "demo" ? "DEMO" : "LOCAL";
  const visibleTasks = useMemo(
    () => chat.tasks.filter((task) => (scope === "all" || task.conversationId === chat.activeConversationId) && (filter === "all" || task.state === filter)),
    [chat.tasks, chat.activeConversationId, filter, scope],
  );

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [chat.messages.length]);

  useEffect(() => {
    const target = focusTarget.current;
    if (target !== null && chat.activeConversationId !== null && (target === NEW_CONVERSATION || target === chat.activeConversationId)) {
      focusTarget.current = null;
      inputRef.current?.focus();
    }
  }, [chat.activeConversationId]);

  const submit = () => {
    if (!available || chat.sending || draft.trim() === "" || tooLong || !activeConversation) return;
    const text = draft;
    const key = draftKey;
    chatProvider
      .send(text)
      .then((accepted) => {
        // Só limpa o rascunho se o runtime aceitou o envio (M2); senão o texto fica para corrigir.
        if (accepted) setDrafts((current) => (current[key] === text ? { ...current, [key]: "" } : current));
        inputRef.current?.focus();
      })
      .catch(() => undefined);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter que confirma composição de IME (Safari: isComposing falso, keyCode 229) não envia.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      submit();
    }
  };

  const badge =
    chat.kind === "demo" ? <SourceBadge source="demo">{DEMO_SEAL}</SourceBadge> : chat.kind === "local" ? <SourceBadge source="local">CHAT LOCAL · PLANEJAMENTO</SourceBadge> : <SourceBadge source="published" tone="neutral">CHAT INDISPONÍVEL</SourceBadge>;

  return (
    <section className="chat-panel content-card" aria-labelledby="chat-title">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon"><Icon name="chat" size={20} /></span>
          <div>
            <span className="eyebrow">Planejamento assistido</span>
            <h2 id="chat-title">Conversas</h2>
            <p>Descreva o que precisa. O orquestrador responde com um plano: quais agentes fariam cada passo. Nada é executado nesta etapa.</p>
          </div>
        </div>
        {badge}
      </div>

      {chat.kind !== "unavailable" && (
        <ul className="notice chat-permanent-notice" aria-label="Avisos permanentes">
          <li><Icon name="shield" size={16} /><span>Execução indisponível nesta etapa: os agentes só aparecem como propostos.</span></li>
          <li>
            <Icon name="clock" size={16} />
            <span>
              {chat.kind === "demo"
                ? "Demonstração local: as regras do orquestrador rodam no seu navegador, sem runtime e sem gravação. Recarregar a página apaga tudo."
                : "Histórico guardado pelo runtime: em memória (perdido ao reiniciar) ou, se configurado, em disco local sem criptografia. Não cole segredos: o texto é guardado como você escreveu."}
            </span>
          </li>
        </ul>
      )}

      {availabilityCopy && (
        <p className={`notice${availabilityCopy.tone ? ` tone-${availabilityCopy.tone}` : ""}`} role="status">
          <Icon name={availabilityCopy.tone ? "alert" : "clock"} size={16} />
          <span>{availabilityCopy.text}</span>
        </p>
      )}
      {chat.notice && (
        <p className="notice tone-warning" role="status">
          <Icon name="info" size={16} />
          <span>{chat.notice}</span>
        </p>
      )}
      {chat.error && (
        <div className="notice tone-danger chat-error" role="alert">
          <Icon name="alert" size={16} />
          <span>{chat.error}</span>
          <span className="chat-error-actions">
            {chat.retryableText !== null && (
              <button type="button" className="button-secondary" onClick={() => void chatProvider.retry()} disabled={chat.sending || !available}>
                Tentar de novo
              </button>
            )}
            <button type="button" className="button-secondary" onClick={() => chatProvider.dismissError()}>Fechar</button>
          </span>
        </div>
      )}

      {chat.availability !== "unavailable" && (
        <div className="chat-layout">
          <nav className="chat-sidebar" aria-label="Conversas">
            <button
              type="button"
              className="button-primary chat-new"
              onClick={() => {
                const before = chatProvider.getState().activeConversationId;
                focusTarget.current = NEW_CONVERSATION;
                void chatProvider.createConversation().finally(() => {
                  if (chatProvider.getState().activeConversationId === before) focusTarget.current = null;
                });
              }}
              disabled={!available}
            >
              <Icon name="chat" size={16} /> Nova conversa
            </button>
            {chat.conversations.length === 0 ? (
              <p className="chat-muted">{available ? "Nenhuma conversa ainda." : "Sem conversas carregadas."}</p>
            ) : (
              <ul className="chat-conversations">
                {chat.conversations.map((conversation) => {
                  const active = conversation.id === chat.activeConversationId;
                  return (
                    <li key={conversation.id}>
                      <button
                        type="button"
                        className={`chat-conversation${active ? " is-active" : ""}`}
                        aria-current={active ? "true" : undefined}
                        onClick={() => {
                          if (conversation.id === chatProvider.getState().activeConversationId) {
                            inputRef.current?.focus();
                            return;
                          }
                          focusTarget.current = conversation.id;
                          void chatProvider.selectConversation(conversation.id).finally(() => {
                            if (chatProvider.getState().activeConversationId !== conversation.id) focusTarget.current = null;
                          });
                        }}
                      >
                        <strong>{conversation.title ?? "Conversa sem título"}</strong>
                        <span>{conversation.messageCount} mensagens · {formatDateTime(conversation.updatedAt)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </nav>

          <div className="chat-main">
            {!activeConversation ? (
              <p className="empty-state">
                <Icon name="info" size={16} />
                <span>{available ? "Crie uma conversa para começar. Exemplo: “Corrija o bug do login e escreva testes, sem publicar.”" : "Aguardando o chat ficar disponível."}</span>
              </p>
            ) : (
              <>
                {/* role="log" num contêiner, para a lista manter a semântica de lista (B8). */}
                <div ref={logRef} className="chat-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Mensagens da conversa" aria-busy={chat.loading}>
                  <ol className="chat-log-list">
                    {chat.loading && chat.messages.length === 0 && (
                      <li className="loading-state"><span className="spinner" aria-hidden="true" />Carregando mensagens...</li>
                    )}
                    {!chat.loading && chat.messages.length === 0 && <li className="chat-muted">Nenhuma mensagem ainda.</li>}
                    {chat.messages.map((message) => <MessageBubble key={message.id} message={message} sourceLabel={sourceLabel} />)}
                    {chat.sending && <li className="chat-muted">O orquestrador está montando o plano...</li>}
                  </ol>
                </div>

                <form
                  className="chat-composer"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                  }}
                >
                  <label htmlFor="chat-input" className="visually-hidden">Mensagem para o orquestrador</label>
                  <textarea
                    id="chat-input"
                    ref={inputRef}
                    value={draft}
                    onChange={(event) => {
                      const value = event.target.value;
                      setDrafts((current) => ({ ...current, [draftKey]: value }));
                    }}
                    onKeyDown={onKeyDown}
                    rows={3}
                    disabled={!available}
                    placeholder="Descreva a tarefa. Enter envia; Shift+Enter quebra a linha."
                    aria-describedby="chat-counter"
                    aria-invalid={tooLong}
                    spellCheck
                  />
                  <div className="chat-composer-footer">
                    <span id="chat-counter" className={`chat-counter${tooLong ? " is-over" : ""}`}>
                      {draftLength}/{MAX_TEXT_CODE_POINTS}
                    </span>
                    <button type="submit" className="button-primary" disabled={!available || chat.sending || draft.trim() === "" || tooLong} aria-busy={chat.sending}>
                      {chat.sending ? "Enviando..." : "Enviar"}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>

          <aside className="chat-tasks" aria-label="Planos">
            <div className="chat-tasks-header">
              <h3>Planos</h3>
              <div className="chat-filter" role="group" aria-label="Mostrar planos de">
                {(["conversation", "all"] as const).map((item) => (
                  <button key={item} type="button" className={`chat-filter-option${scope === item ? " is-active" : ""}`} aria-pressed={scope === item} onClick={() => setScope(item)}>
                    {item === "conversation" ? "Esta conversa" : "Todas as conversas"}
                  </button>
                ))}
              </div>
              <div className="chat-filter" role="group" aria-label="Filtrar planos por estado">
                {TASK_FILTERS.map((item) => (
                  <button key={item.id} type="button" className={`chat-filter-option${filter === item.id ? " is-active" : ""}`} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            {chat.tasksTruncated && <p className="chat-muted">Mostrando só os planos mais recentes; os mais antigos não foram carregados.</p>}
            {visibleTasks.length === 0 ? (
              <p className="chat-muted">Nenhum plano {filter === "all" ? "" : `com estado “${TASK_STATE_LABELS[filter].toLowerCase()}” `}{scope === "all" ? "em nenhuma conversa" : "nesta conversa"}.</p>
            ) : (
              visibleTasks.map((task) => (
                <div key={task.id} className="chat-task">
                  <p className="chat-task-agents">
                    Conversa de origem:{" "}
                    {task.conversationId === chat.activeConversationId ? (
                      <strong>{conversationLabel(chat, task.conversationId)}</strong>
                    ) : (
                      <button type="button" className="chat-link" onClick={() => void chatProvider.selectConversation(task.conversationId)}>
                        {conversationLabel(chat, task.conversationId)}
                      </button>
                    )}
                    <br />
                    Agentes propostos: {task.agentIds.map(agentName).join(", ")}
                  </p>
                  <PlanCard
                    task={task}
                    plan={chat.plans[task.id]}
                    demo={chat.kind === "demo"}
                    loading={chat.plansLoading.includes(task.id)}
                    cancelling={chat.cancelling === task.id}
                    onCancel={() => void chatProvider.cancel(task.id)}
                  />
                  {chat.kind === "local" && execution !== undefined && <ExecutionPanel task={task} state={execution.state} client={execution.client} />}
                  {!chat.plans[task.id] && chat.kind === "local" && (
                    <button type="button" className="button-secondary" onClick={() => void chatProvider.loadPlan(task.id)}>Carregar plano</button>
                  )}
                </div>
              ))
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
