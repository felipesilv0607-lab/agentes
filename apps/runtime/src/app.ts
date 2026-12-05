/**
 * Montagem do runtime: catálogo neutro, Permission Engine, Event Store,
 * estado dos agentes e API HTTP.
 *
 * INFRAESTRUTURA FUNCIONAL, NÃO AGENTES AUTÔNOMOS: nesta etapa o runtime não
 * executa ferramentas, não escreve em disco e não roda tarefas. Ele expõe o
 * catálogo, o estado (todos os agentes em repouso), os eventos e o status, e
 * decide permissões que ainda nenhum executor consulta. O Model Gateway existe
 * (desativado por padrão), mas nenhuma rota HTTP e nenhum agente o aciona.
 */

import { once } from "node:events";
import type { AddressInfo } from "node:net";

import { loadRuntimeCatalog } from "./catalog.ts";
import type { RuntimeCatalog } from "./catalog.ts";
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
  /** Streams SSE abertos (observabilidade e testes). */
  activeStreams(): number;
  /** Conexões TCP abertas no servidor (observabilidade e testes). */
  openConnections(): Promise<number>;
  close(): Promise<void>;
}

export async function startRuntime(config: RuntimeConfig, options: StartRuntimeOptions = {}): Promise<RunningRuntime> {
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const catalog = loadRuntimeCatalog(config.repoRoot);
  const permissions = createPermissionEngine(catalog.agents, { isolationEnabled: config.isolationEnabled });
  const events = createInMemoryEventStore({ maxEvents: config.maxEvents });
  const state = createAgentStateStore(catalog.ids);
  const models = createModelGateway(options.modelGateway ?? DISABLED_MODEL_GATEWAY_CONFIG, {
    ...(options.modelFetch ? { fetch: options.modelFetch } : {}),
    // O token do runtime e a raiz do repositório nunca podem sair para um provedor.
    protectedValues: [config.token, config.repoRoot],
  });
  const http = createRuntimeHttpServer({ config, catalog, events, state, startedAt, modelGateway: models, now });

  http.server.listen({ host: config.host, port: config.port, exclusive: true });
  await once(http.server, "listening");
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
    activeStreams: () => http.activeStreams(),
    openConnections: () =>
      new Promise<number>((resolve, reject) => http.server.getConnections((error, count) => (error ? reject(error) : resolve(count)))),
    async close(): Promise<void> {
      http.closeStreams();
      const closed = once(http.server, "close");
      http.server.close();
      http.server.closeAllConnections();
      await closed;
    },
  };
}
