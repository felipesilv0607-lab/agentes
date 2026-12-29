/**
 * Montagem do runtime: catálogo neutro, Permission Engine, Event Store,
 * estado dos agentes e API HTTP.
 *
 * INFRAESTRUTURA FUNCIONAL, NÃO AGENTES AUTÔNOMOS: nesta etapa o runtime não
 * executa ferramentas nem roda tarefas (S20 fechada), e só escreve em disco com
 * `AGENTES_RUNTIME_DATA_DIR` (journal, ADR 0007, proposta). Ele expõe o catálogo,
 * o estado (todos os agentes em repouso), os eventos e o status, e decide
 * permissões que nenhuma execução real exercitou. O Model Gateway existe
 * (desativado por padrão), mas nenhuma rota HTTP e nenhum agente o aciona.
 */

import { once } from "node:events";
import type { AddressInfo } from "node:net";

import { createOrchestrator } from "../../../packages/orchestrator/src/index.ts";
import { loadRuntimeCatalog } from "./catalog.ts";
import type { RuntimeCatalog } from "./catalog.ts";
import { createApprovalService } from "./approval/approvalService.ts";
import { createChatService } from "./chat/chatService.ts";
import { createExecutionCoordinator, planHashOf } from "./execution/coordinator.ts";
import type { ExecutionCoordinator } from "./execution/coordinator.ts";
import { S20_GATE } from "./execution/gate.ts";
import { resolveCommit } from "./workspace/gitTree.ts";
import { exportWorkspaceFiles } from "./workspace/workspaceManager.ts";
import { createConversationStore } from "./chat/conversationStore.ts";
import { createCursorCodec } from "./chat/cursor.ts";
import { createIdempotencyStore } from "./chat/idempotency.ts";
import { createRateLimiter } from "./chat/rateLimit.ts";
import type { ChatHttpDependencies } from "./http/server.ts";
import { createUnitOfWork } from "./storage/unitOfWork.ts";
import { openJournal, reduceJournal } from "./storage/journal.ts";
import type { Journal } from "./storage/journal.ts";
import { createPlanRepository } from "./tasks/planRepository.ts";
import type { RuntimeConfig } from "./config.ts";
import { createInMemoryEventStore } from "./events/eventStore.ts";
import type { EventStore } from "./events/eventStore.ts";
import { createRuntimeHttpServer } from "./http/server.ts";
import { createPermissionEngine } from "./permissions/engine.ts";
import type { PermissionEngine } from "./permissions/engine.ts";
import { DISABLED_MODEL_GATEWAY_CONFIG } from "./models/config.ts";
import type { ModelGatewayConfig } from "./models/config.ts";
import { createModelGateway } from "./models/gateway.ts";
import type { ModelGateway } from "./models/gateway.ts";
import type { FetchLike } from "./models/types.ts";
import { createAgentStateStore } from "./state/agentState.ts";
import type { AgentStateStore } from "./state/agentState.ts";

export interface StartRuntimeOptions {
  /** Configuração do Model Gateway (padrão: desativado, sem provedores). */
  modelGateway?: ModelGatewayConfig;
  /** `fetch` substituto para os provedores (somente testes). */
  modelFetch?: FetchLike;
  now?: () => Date;
  /** Z22: mostra o código de aprovação SÓ no terminal do runtime (main.ts); padrão: descarta. */
  announceExecutionCode?: (executionId: string, code: string) => void;
}

export interface RunningRuntime {
  url: string;
  port: number;
  startedAt: Date;
  catalog: RuntimeCatalog;
  permissions: PermissionEngine;
  events: EventStore;
  state: AgentStateStore;
  /**
   * Model Gateway (Bloco 3). Nenhuma rota HTTP e nenhum agente o aciona nesta
   * etapa; exposto aqui para testes e para uso futuro mediado pelo Permission Engine.
   */
  models: ModelGateway;
  /**
   * Componentes do chat da 5A, ou `null` com `AGENTES_RUNTIME_CHAT_ENABLED=false`
   * (padrão). Expostos para testes (por exemplo, falha fechada injetada).
   */
  chat: Omit<ChatHttpDependencies, "writeToken"> | null;
  /** Execution Coordinator do 5B, ou `null` sem `AGENTES_RUNTIME_EXECUTION_ENABLED=true`. Portão da S20 sempre fechado. */
  execution: ExecutionCoordinator | null;
  /** Streams SSE abertos (observabilidade e testes). */
  activeStreams(): number;
  /** Bloco 7: journal durável, ou `null` sem `AGENTES_RUNTIME_DATA_DIR` (só memória). */
  journal: Journal | null;
  /** Conexões TCP abertas no servidor (observabilidade e testes). */
  openConnections(): Promise<number>;
  close(): Promise<void>;
}

/** Reserva mínima de eventos de planejamento com o chat ligado (A3). */
export const MIN_PLANNING_RESERVE = 100;

export async function startRuntime(config: RuntimeConfig, options: StartRuntimeOptions = {}): Promise<RunningRuntime> {
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const catalog = loadRuntimeCatalog(config.repoRoot);
  const permissions = createPermissionEngine(catalog.agents, { isolationEnabled: config.isolationEnabled });
  // A3 (ADR 0003, seção 13.5): com o chat ligado, metade da capacidade fica reservada aos lotes
  // de planejamento e metade ao pipeline de observabilidade; desligado, tudo fica com o pipeline.
  const planningReserve = config.chatEnabled && config.writeToken ? Math.floor(config.maxEvents / 2) : 0;
  // Falha fechada na inicialização: com o chat ligado, a reserva precisa caber ao menos em alguns
  // planos completos (o maior lote tem 1 + 2 × 5 eventos), senão todo envio seria 503.
  if (config.chatEnabled && config.writeToken && planningReserve < MIN_PLANNING_RESERVE) {
    throw new RangeError(`maxEvents insuficiente para o chat (mínimo ${2 * MIN_PLANNING_RESERVE})`);
  }
  // Bloco 7 (ADR 0007, proposta): journal aberto e conferido ANTES de qualquer rota; cadeia,
  // esquema ou dados inconsistentes impedem a inicialização (falha fechada).
  const journal = config.dataDir === null ? null : openJournal(config.dataDir, { now, forbiddenRoot: config.repoRoot });
  // Revisão de persistência (B3): qualquer falha DEPOIS de abrir o journal o fecha (nada fica aberto).
  const guarded = <T>(build: () => T): T => {
    try {
      return build();
    } catch (error) {
      journal?.close();
      throw error;
    }
  };
  let restored;
  let events: EventStore;
  try {
    restored = journal === null ? null : reduceJournal(journal.takeOps());
    events = createInMemoryEventStore({ maxEvents: config.maxEvents, planningReserve, ...(journal ? { journal, initial: restored!.events } : {}) });
  } catch (error) {
    journal?.close();
    throw error;
  }
  const state = createAgentStateStore(catalog.ids);
  const models = guarded(() => createModelGateway(options.modelGateway ?? DISABLED_MODEL_GATEWAY_CONFIG, {
    ...(options.modelFetch ? { fetch: options.modelFetch } : {}),
    // Os tokens do runtime e a raiz do repositório nunca podem sair para um provedor.
    protectedValues: [config.token.reveal(), ...(config.writeToken ? [config.writeToken.reveal()] : []), config.repoRoot],
  }));
  // Chat da 5A só com o flag (ADR 0003 rev. 6, seção 4.3: desligado, nenhuma rota nova existe).
  // Regras do orquestrador inválidas contra o catálogo derrubam a inicialização.
  let chat: ChatHttpDependencies | null = null;
  if (config.chatEnabled && config.writeToken) {
    let conversations;
    let idempotency;
    let plans;
    try {
      conversations = createConversationStore(restored ? { conversations: restored.conversations, messages: restored.messages } : undefined);
      idempotency = createIdempotencyStore(restored ? { entries: restored.idempotency, nowMs: now().getTime() } : undefined);
      plans = createPlanRepository(restored ? { records: restored.tasks, knownAgentIds: catalog.ids, conversationIds: new Set(conversations.list().map((conversation) => conversation.id)) } : undefined);
    } catch (error) {
      journal?.close();
      throw error;
    }
    const unitOfWork = guarded(() => createUnitOfWork(journal ? { journal } : {}));
    const service = guarded(() => createChatService({
      eventStore: events,
      conversations,
      plans,
      idempotency,
      unitOfWork,
      orchestrator: createOrchestrator(catalog.agents),
      permissions,
      knownAgentIds: catalog.ids,
      now,
    }));
    chat = { service, limiter: createRateLimiter(), cursors: createCursorCodec(), unitOfWork, conversations, idempotency, writeToken: config.writeToken.reveal() };
  }
  // 5B (ADR 0004 rev. 2, aceita): rotas de preparação/aprovação/cancelamento atrás do flag.
  // Portão da S20 FECHADO, sem lançador do laço, sem sandbox e sem comandos (Z15): nenhuma
  // execução real acontece. `executionGate.test.ts` confere esta montagem.
  let execution: ExecutionCoordinator | null = null;
  if (chat !== null && config.executionEnabled) {
    const chatService = chat.service;
    execution = guarded(() => createExecutionCoordinator({
      approvals: createApprovalService(catalog.ids),
      engine: permissions,
      accessModeOf: (agentId) => catalog.get(agentId)?.accessMode,
      gate: S20_GATE,
      taskInfo: (conversationId, taskId) => {
        try {
          const task = chatService.getTask(conversationId, taskId);
          return { state: task.state, agentIds: task.agentIds, planHash: planHashOf(chatService.getPlan(conversationId, taskId)) };
        } catch {
          return null;
        }
      },
      baseCommit: () => resolveCommit(config.repoRoot, "HEAD"),
      workspace: (agentId, baseCommit) => exportWorkspaceFiles({ repoRoot: config.repoRoot, baseCommit, engine: permissions, agentId }),
      launcher: null,
      sandbox: null,
      announceCode: options.announceExecutionCode ?? (() => {}),
      now,
    }));
    // Tarefa cancelada ou alterada no chat: execuções dela que não valem mais são encerradas já.
    const coordinator = execution;
    chatService.subscribe((event) => {
      if (event.name === "task.updated") coordinator.taskChanged(event.data.conversationId, event.data.task.id);
    });
    // Recuperação da inicialização (Adendo 3): fail-closed. Execuções vivem só em memória
    // (nada a retomar; ADR 0007 pendente); sem sandbox, nada a remover. Falha deixa o
    // Coordinator recusando aprovações (`recovery-pending`) — nunca retoma nada.
    try {
      await execution.recover();
    } catch {
      // registrado pelo estado do Coordinator; o runtime sobe sem aceitar aprovações
    }
  }
  const http = guarded(() => createRuntimeHttpServer({ config, catalog, events, state, startedAt, modelGateway: models, now, chat, execution }));

  http.server.listen({ host: config.host, port: config.port, exclusive: true });
  try {
    await once(http.server, "listening");
  } catch (error) {
    journal?.close();
    throw error;
  }
  const { port } = http.server.address() as AddressInfo;
  const hostForUrl = config.host === "::1" ? "[::1]" : config.host;

  return {
    url: `http://${hostForUrl}:${port}`,
    port,
    startedAt,
    catalog,
    permissions,
    events,
    state,
    models,
    chat: chat === null ? null : (({ writeToken: _writeToken, ...rest }) => Object.freeze(rest))(chat),
    execution,
    journal,
    activeStreams: () => http.activeStreams(),
    openConnections: () =>
      new Promise<number>((resolve, reject) => http.server.getConnections((error, count) => (error ? reject(error) : resolve(count)))),
    async close(): Promise<void> {
      await execution?.shutdown();
      http.closeStreams();
      const closed = once(http.server, "close");
      http.server.close();
      http.server.closeAllConnections();
      await closed;
      journal?.close();
    },
  };
}
