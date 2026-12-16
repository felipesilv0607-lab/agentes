# Mapa do projeto

Estado em 2026-12-14: Blocos 1 a 4 e a observabilidade (ADR 0002) implementados, integrados em `feat/runtime-blocks-1-2` (merge commit `94add72`) e testados localmente e no CI remoto (run `49417035013`); pendentes de revisão humana e de merge na `main` (PR #1) (ver `docs/architecture/adr-0001-runtime-proprio.md` e `docs/roadmap.md`). O Bloco 5 está especificado na ADR 0003 (proposta, não aceita) e não foi iniciado. Nenhum agente autônomo executa: o Permission Engine só decide, ainda não existe executor e a execução de agentes escritores permanece desabilitada. O Model Gateway existe, desativado por padrão, sem rota HTTP e sem chamador. Não implementados: executor de tarefas, isolamento Docker (Arquitetura B; Docker desativado) e PostgreSQL. A-M3 continua adiado.

| Caminho | O que é | Situação |
|---|---|---|
| `AGENTS.md`, `standards/` | Regras do projeto, baseline de segurança e política de agentes | Governança (alteração só com autorização humana) |
| `packages/agent-catalog/agents.json` | **Fonte única** dos metadados dos nove agentes | Governança |
| `packages/agent-catalog/instructions/<id>.md` | **Instruções neutras** de cada agente; as únicas carregadas pelo runtime | Governança |
| `packages/agent-catalog/adapters/codex/instructions/<id>.md` | Cópia **legada congelada** das instruções do Codex; fonte exclusiva dos TOMLs | Governança; temporário |
| `packages/agent-catalog/adapters/codex/instruction-differences.json` | 14 diferenças aprovadas entre legado e neutro (parágrafo, SHA-256, justificativa) | Governança; temporário |
| `packages/agent-catalog/adapters/codex/layout.json` | Cabeçalhos e final de arquivo dos TOMLs antigos, usados só pelo adaptador Codex | Temporário |
| `packages/agent-catalog/src/` | Tipos, validação do catálogo e renderização dos adaptadores (puro, sem Node) | Implementado |
| `packages/orchestrator/src/` | Orquestrador determinístico do Bloco 5A (ADR 0003, seção 7): vocabulário v2 com H1 (K2–K6), roteamento para `plan`/`clarification`/`forbidden` e plano de até 5 agentes; puro (sem Node, rede, relógio ou acaso), sem execução; ainda não ligado a rotas | Implementado (5A, passo 4); testes em `packages/orchestrator/test/`, executados diretamente pelo CI (passo "Orchestrator tests"); tipos dos testes verificados pelo typecheck do runtime |
| `packages/contracts/src/` | Contrato de eventos (envelope, hierarquia, versões), contrato da API REST/SSE, status do runtime (`status.ts`) e snapshot público e índice (`publicSnapshot.ts`) | Implementado; ainda sem produtor real de eventos |
| `.gitattributes` | Força LF no catálogo neutro e nos adaptadores gerados (paridade byte a byte em clones Windows) | Implementado |
| `scripts/generate-agent-adapters.mjs` | Gera/confere os adaptadores (`--check` / `--write`) | Implementado |
| `.codex/agents/*.toml` | Adaptador **temporário** do Codex, gerado pelo catálogo | Gerado; não editar à mão |
| `apps/dashboard/src/data/agentCatalog.ts` | Cópia do catálogo para o dashboard, sem instruções | Gerado; não editar à mão |
| `apps/dashboard/` | Dashboard React + Vite + Three.js; fontes DEMO (padrão do build e do Pages), LOCAL (`npm run dev:local`) e PUBLICADO (`npm run build:published`) | Mantido; Bloco 4 implementado |
| `apps/dashboard/src/services/agents/` | `AgentProvider` e `DemoAgentProvider` | Mantido |
| `apps/dashboard/src/services/observability/` | `RuntimeAgentProvider` (REST + SSE por fetch, reconexão), `PublishedSnapshotProvider`, `DemoDataProvider`, leitor SSE, rótulos e escolha da fonte | Implementado e testado localmente |
| `apps/dashboard/src/features/observability/` | Painel "Saúde do runtime" e painel de eventos reais | Implementado |
| `apps/dashboard/vite.config.ts` | Proxy local `/runtime-api` (token injetado no servidor, só em `dev:local`), CSP por modo, `fs.allow` para os contratos | Configuração de build |
| `apps/dashboard/scripts/check-bundle.mjs` | Verificação do bundle: sem proxy local, loopback ou token; `connect-src` conforme o modo | Implementado; no CI |
| `apps/publisher/` | Publisher: coleta do runtime, lista de permissão, parser estrito, varredura, ensaio em `out/` (ignorado), cópia com confirmação; sem git e sem credencial | Implementado e testado localmente |
| `apps/runtime/src/models/` | Model Gateway (Ollama, OpenAI, Anthropic), configuração `AGENTES_*`, guarda de saída, registro de uso | Implementado; desativado por padrão; sem rota HTTP e sem chamador |
| `apps/runtime/src/version.ts` | Versão exposta em `/api/status` | Implementado |
| `docs/architecture/adr-0002-observabilidade-e-publicacao.md` | Decisão de observabilidade e publicação pública | Aceito; pendente de revisão humana |
| `docs/architecture/adr-0003-bloco-5-chat-orquestrador.md` | Especificação do Bloco 5 (chat, Task Manager, orquestrador; 5A sem execução, 5B bloqueado) | Aceita (rev. 6) em 2026-12-14; decisões H1–H6 na seção 13.4; implementação da 5A em andamento (ver `docs/roadmap.md`) |
| `docs/architecture/adr-0003-revisao-tecnica.md` | Relatório técnico da revisão 6 da ADR 0003 | Registro; não é revisão independente |
| `docs/observability-contracts.md`, `docs/model-gateway.md`, `docs/public-snapshots.md`, `docs/roadmap.md` | Contratos, configuração de provedores, procedimento de snapshots, estado consolidado | Documentação |
| `apps/runtime/src/config.ts` | Configuração por ambiente: token, loopback, origens; isolamento fixo em desativado | Implementado; governança |
| `apps/runtime/src/chat/`, `apps/runtime/src/tasks/`, `apps/runtime/src/storage/unitOfWork.ts` | Núcleo do chat da 5A (ADR 0003, seções 4.2, 4.3 etapas 8–11, 5.4, 6.3 e 9): `chatService`, ConversationStore, IdempotencyStore, rate limiter, PlanRepository, Task Manager restrito e Unit of Work; texto só no ConversationStore. `chatRoutes.ts` (rotas da lista fechada, etapas 5–6, despacho síncrono) e `cursor.ts` (cursor HMAC com chave por inicialização) | Implementado (5A, passos 5 e 7); ligado ao servidor **só com `AGENTES_RUNTIME_CHAT_ENABLED=true`**; testes em `apps/runtime/test/chatCore.test.ts`, `chatHttp.test.ts` e `forkBenchmark.test.ts` |
| `apps/runtime/src/catalog.ts` | Carrega `packages/agent-catalog` (sem links, falha fechada) | Implementado |
| `apps/runtime/src/permissions/` | Permission Engine (negação por padrão) e validação de caminhos/globs | Parcial: decide e é testado, mas nenhum executor aplica as decisões; listas de governança e de leitura com lacunas conhecidas (A-M3, adiado; ver ADR); governança |
| `apps/runtime/src/events/eventStore.ts` | Event Store em memória, append-only, validado pelo contrato | Implementado |
| `apps/runtime/src/state/agentState.ts` | Estado observável dos agentes (todos em repouso) | Implementado |
| `apps/runtime/src/http/server.ts` | API REST + SSE com token. Chat desligado (padrão): somente leitura, comportamento anterior. Chat ligado: rotas de chat com token de escrita na ordem da seção 4.3 da ADR 0003, eventos SSE de chat só para o token de escrita, status 2.0 | Implementado |
| `apps/runtime/src/app.ts`, `main.ts` | Montagem e ponto de entrada (`npm start`) | Implementado; nenhum agente executa |
| `scripts/agent-scope-check.mjs` | Verificador de escopo para tarefas do Codex | Detecção auxiliar; **não** é barreira de segurança |
| `docs/event-contract.md` | Especificação do contrato de eventos | Proposta; validadores em `packages/contracts` |
| `docs/dashboard-risk-assessment.md` | Avaliação de riscos do dashboard (F0) | Mantido |
| `.github/workflows/deploy.yml` | CI e publicação no GitHub Pages | Mantido |

## Testes

| Arquivo | Cobre | No CI |
|---|---|---|
| `scripts/contract.test.mjs` | Documento do contrato de eventos e regras (via `packages/contracts`) | Sim |
| `scripts/security-baseline.test.mjs` | Presença dos requisitos no texto das políticas | Sim |
| `scripts/encoding.test.mjs` | Codificação dos arquivos de texto rastreados | Sim |
| `scripts/agent-catalog.test.mjs` | Catálogo do dashboard × TOMLs, escopos e matriz da política | Sim |
| `scripts/agent-adapters.test.mjs` | Catálogo neutro, equivalência legado × neutro, paridade byte a byte dos adaptadores, gerador e links (symlinks de arquivo só em Linux) | Sim |
| `scripts/contracts-package.test.mjs` | Pacote de contratos e contrato da API | Sim |
| `scripts/agent-scope-check.test.mjs` | Verificador de escopo (auxiliar) | Sim, em job separado que não bloqueia a publicação |
| `apps/runtime/test/*.test.ts` | Configuração, catálogo, Permission Engine, Event Store, API, SSE, `/api/status` e Model Gateway (provedores simulados) | Sim |
| `scripts/observability-contracts.test.mjs` | Contratos de status, página de eventos, snapshot público e índice; regressão R-04 | Sim (executado no CI remoto desde a run `49417035013`) |
| `apps/publisher/test/*.test.ts` | Lista de permissão, conteúdo venenoso, falha fechada, histórico, cópia com confirmação, integração com o runtime real | Sim (executado no CI remoto desde a run `49417035013`) |
| `apps/dashboard/test/*.test.ts` | Provedores DEMO/LOCAL/PUBLICADO, SSE, reconexão, offline, fonte, integração com o runtime real | Sim (executado no CI remoto desde a run `49417035013`) |
| `apps/dashboard/scripts/check-bundle.mjs` | Bundles DEMO e PUBLICADO sem proxy local, loopback ou token; CSP | Sim (executado no CI remoto desde a run `49417035013`) |
| `node scripts/generate-agent-adapters.mjs --check` | Paridade dos adaptadores e diferenças aprovadas | Sim |

Verificação de tipos dos pacotes (usa o TypeScript já instalado no dashboard):

```text
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/contracts/tsconfig.json
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/agent-catalog/tsconfig.json
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/orchestrator/tsconfig.json
```
