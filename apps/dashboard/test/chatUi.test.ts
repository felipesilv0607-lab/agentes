/**
 * Passo 9 (ADR 0003, seção 10): renderização da tela de conversas e do cartão do plano
 * (Vite `ssrLoadModule` + `react-dom/server`, sem dependência nova). Verifica:
 * - acessibilidade: `role="log"`, `aria-live`, rótulo do campo, contador;
 * - só planejamento: prévia "não executável", aviso de execução indisponível, nenhuma ação
 *   de aprovar ou executar, cancelar só para plano `planned`;
 * - texto da pessoa como texto puro (escapado, sem HTML);
 * - PUBLICADO/build: aviso de chat indisponível e nenhum campo de envio.
 */

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";
import type { ViteDevServer } from "vite";

import { DemoChatProvider } from "../src/services/chat/DemoChatProvider.ts";
import { initialChatState } from "../src/services/chat/types.ts";
import type { ChatState } from "../src/services/chat/types.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let counter = 0;
const uuid = (): string => `00000000-0000-4000-8000-${(counter += 1).toString(16).padStart(12, "0")}`;

async function withRenderer(run: (render: (state: ChatState) => string, renderPlan: (props: Record<string, unknown>) => string) => Promise<void>): Promise<void> {
  const server: ViteDevServer = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
  try {
    const react = await import("react");
    const dom = await import("react-dom/server");
    const { ChatPanel } = (await server.ssrLoadModule("/src/features/chat/ChatPanel.tsx")) as { ChatPanel: (props: { chat: ChatState }) => unknown };
    const { PlanCard } = (await server.ssrLoadModule("/src/features/chat/PlanCard.tsx")) as { PlanCard: (props: Record<string, unknown>) => unknown };
    await run(
      (state) => dom.renderToStaticMarkup(react.createElement(ChatPanel as never, { chat: state })),
      (props) => dom.renderToStaticMarkup(react.createElement(PlanCard as never, props)),
    );
  } finally {
    await server.close();
  }
}

test("UI do chat: acessível, só planejamento, texto puro e indisponível no PUBLICADO", async () => {
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation("Login <b>");
  await demo.send("Corrija o bug do login <img src=x onerror=alert(1)> e escreva testes, sem publicar.");
  const state = demo.getState();
  const task = state.tasks[0]!;

  await withRenderer(async (render, renderPlan) => {
    const html = render(state);
    // B8: role="log" no contêiner; a lista mantém a semântica (<ol> com <li>) e não há
    // role="status" aninhado dentro do log.
    assert.match(html, /<div[^>]*role="log"[^>]*aria-live="polite"[^>]*>\s*<ol class="chat-log-list">/);
    const log = html.slice(html.indexOf('role="log"'), html.indexOf("</ol>", html.indexOf('role="log"')));
    assert.doesNotMatch(log, /role="status"/);
    assert.match(html, /Orquestrador · sistema/);
    assert.match(html, /DEMO — simulação local, nada é salvo nem executado/);
    assert.match(html, /Conversa de origem:/);
    assert.match(html, /Execução indisponível nesta etapa/);
    assert.match(html, /<label[^>]*for="chat-input"/);
    assert.match(html, /0\/4000/);
    // Texto da pessoa escapado: nenhuma tag injetada.
    assert.ok(!html.includes("<img src=x"), "texto renderizado como texto puro");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(!html.includes("<b>"), "título também é texto puro");
    // Só planejamento.
    assert.match(html, /não executável nesta etapa/);
    assert.match(html, /Execução indisponível nesta etapa/);
    assert.match(html, /Cancelar plano/);
    assert.doesNotMatch(html, /Aprovar|Executar|Approve|Execute|Run /i);
    assert.match(html, /isolation-unavailable/, "regra real do Permission Engine na prévia de escrita");

    // Plano cancelado: nada a cancelar (botão desabilitado).
    const cancelled = renderPlan({ task: { ...task, state: "cancelled" }, plan: state.plans[task.id], demo: true, cancelling: false, onCancel: () => undefined });
    assert.match(cancelled, /<button[^>]*disabled=""[^>]*>Cancelar plano<\/button>/);
    assert.match(cancelled, /nada a cancelar/);
    // N3: sem plano e sem leitura em andamento → "não carregados", sem spinner nem status.
    const notLoaded = renderPlan({ task, plan: undefined, demo: false, loading: false, cancelling: false, onCancel: () => undefined });
    assert.match(notLoaded, /Detalhes do plano não carregados/);
    assert.doesNotMatch(notLoaded, /role="status"/);
    assert.match(renderPlan({ task, plan: undefined, demo: false, loading: true, cancelling: false, onCancel: () => undefined }), /role="status"[^>]*>.*Carregando plano/);
    // M4/N6: plano cancelado exibe os passos como cancelados.
    assert.doesNotMatch(cancelled, />Proposto</);

    // PUBLICADO/build: aviso e nenhum campo de envio.
    const unavailable = render(initialChatState("unavailable", "unavailable"));
    assert.match(unavailable, /não existe nesta versão publicada/);
    assert.doesNotMatch(unavailable, /<textarea/);
    assert.doesNotMatch(unavailable, /Nova conversa/);

    // LOCAL desligado: explica como ligar, sem nomes de variáveis (bundle) e sem envio possível.
    const disabled = render({ ...initialChatState("local", "disabled") });
    assert.match(disabled, /desligado no runtime \(padrão seguro\)/);
    assert.match(disabled, /<button[^>]*disabled=""[^>]*>.*Nova conversa/);
    assert.doesNotMatch(disabled, /AGENTES_RUNTIME_/);

    // B10: passo de leitura nunca diz "não consultado".
    assert.doesNotMatch(html, /não consultado/);

    // B9: falha no carregamento do módulo não diz "versão publicada".
    const loadFailed = render(initialChatState("demo", "load-failed"));
    assert.match(loadFailed, /Falha ao carregar o chat neste navegador/);
    assert.doesNotMatch(loadFailed, /versão publicada/);

    // Erro sem conversa aberta também aparece (B9).
    assert.match(render({ ...initialChatState("local", "available"), error: "Falha X" }), /role="alert"[\s\S]*Falha X/);

    // Erro de envio repetível: botão "Tentar de novo"; erro com role="alert".
    const failed = render({ ...state, error: "Falha ao falar com o runtime local. Verifique a conexão.", retryableText: "x" });
    assert.match(failed, /role="alert"/);
    assert.match(failed, /Tentar de novo/);
  });
});

test("UI do escritório: inspetor \"Tarefas deste agente\" com a conversa de origem; texto do LOCAL com chat", async () => {
  const { DemoDataProvider } = await import("../src/services/observability/DemoDataProvider.ts");
  const { tasksForAgent } = await import("../src/services/chat/types.ts");
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation("Login");
  await demo.send("Revise o código do login.");
  const state = demo.getState();
  const data = new DemoDataProvider().getState();
  const proposedId = state.tasks[0]!.agentIds[0]!;
  const ordered = { ...data, agents: { ...data.agents, agents: [...data.agents.agents].sort((a, b) => (a.id === proposedId ? -1 : b.id === proposedId ? 1 : 0)) } };
  const server: ViteDevServer = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
  try {
    const react = await import("react");
    const dom = await import("react-dom/server");
    const { VirtualOffice } = (await server.ssrLoadModule("/src/features/virtual-office/VirtualOffice.tsx")) as { VirtualOffice: (props: Record<string, unknown>) => unknown };
    const render = (props: Record<string, unknown>) => dom.renderToStaticMarkup(react.createElement(VirtualOffice as never, props));
    const withChat = render({ data: ordered, proposedAgentIds: new Set([proposedId]), agentTasks: (id: string) => tasksForAgent(state, id), chatPlanning: true });
    assert.match(withChat, /Tarefas deste agente/);
    assert.match(withChat, /Login/);
    assert.match(withChat, /Proposto no plano/);
    assert.match(withChat, /proposto no plano da conversa/);
    const pages = render({ data: ordered });
    assert.doesNotMatch(pages, /Tarefas deste agente/);
    assert.doesNotMatch(pages, /Proposto no plano/);
    const local = render({ data: { ...ordered, source: "local" }, chatPlanning: true, agentTasks: () => [] });
    assert.match(local, /planejamento sem execução/);
  } finally {
    await server.close();
  }
});
