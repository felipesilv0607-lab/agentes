# Mapa do projeto

*Registro histórico (2026-12-14), superado pelos parágrafos seguintes; mantido como está:* Estado em 2026-12-14: Blocos 1 a 4 e a observabilidade (ADR 0002) implementados, integrados em `feat/runtime-blocks-1-2` (merge commit `94add72`) e testados localmente e no CI remoto (run `49417035013`); pendentes de revisão humana e de merge na `main` (PR #1) (ver `docs/architecture/adr-0001-runtime-proprio.md` e `docs/roadmap.md`). O Bloco 5 está especificado na ADR 0003 (proposta, não aceita) e não foi iniciado. Nenhum agente autônomo executa: o Permission Engine só decide, ainda não existe executor e a execução de agentes escritores permanece desabilitada. O Model Gateway existe, desativado por padrão, sem rota HTTP e sem chamador. Não implementados: executor de tarefas, isolamento Docker (Arquitetura B; Docker desativado) e PostgreSQL. A-M3 continua adiado.

*Registro histórico (2026-12-16), superado pelo parágrafo de 2026-12-19:* Estado em 2026-12-16 (branch local `feat/block-5a`, sem push): Bloco 5A implementado e testado localmente (ADR 0003, seção 13.5 e `docs/roadmap.md`): chat de **planejamento** no runtime (rotas só com `AGENTES_RUNTIME_CHAT_ENABLED=true`; padrão desligado), proxy local com lista fechada e token de escrita separado, e tela "Conversas" no dashboard. Nenhuma execução: não há rota de aprovação nem de execução; os Blocos 5B, 6 e 7 continuam bloqueados até autorização própria.

Estado em 2026-12-21 (conferido por `git ls-remote` e `gh`; **nada disto está na `main`**, que continua em `1f551ae`): `feat/block-5a` foi enviada em 2026-12-19 (cabeça remota `ba1aa10`; commits posteriores só locais) e é a cabeça da **PR #3**, aberta **em rascunho** para a `main` (`REVIEW_REQUIRED`, `BLOCKED`, nenhuma revisão; contém também os commits da PR #1). A run [`50422576393`](https://github.com/felipesilv0607-lab/agentes/actions/runs/50422576393) (evento `pull_request`, `ba1aa10`) teve sucesso em `verify-and-build`, `scope-checker-tests` e `build-pages-artifact`, com `deploy` ignorado: M3 e P1 (CI) **verificados no `pull_request`**; o evento `push` na `main` (envio do artefato e deploy) **não foi executado** e depende de revisão humana e merge. A PR #1 continua aberta, aguardando revisão humana. O restante do parágrafo seguinte continua válido.

*Registro histórico (2026-12-19), superado pelo parágrafo de 2026-12-21 quanto a push, PR e CI:* Estado em 2026-12-19 (branch local `feat/block-5a`, nada enviado ao remoto; **nada disto está na `main`**): os Blocos 1 a 4 continuam em `feat/runtime-blocks-1-2`, na PR #1 (aberta, aguardando revisão humana). Em `feat/block-5a`, que descende dessa branch: Bloco 5A (chat de planejamento, sem execução); governança unificada (ADR 0005, proposta); Workspace Manager, Approval Service e Sandbox Runner Docker implementados e testados localmente, **sem chamador de produção** e com execução real desligada (ADR 0006, proposta); CI com M3 e P1 (CI) implementados só localmente; Publisher gravando apenas snapshots na forma canônica (`0b4a87a`). Bloco 5B não iniciado (ADR 0004 rev. 2, proposta, na branch `docs/adr-0004-rev2`); Bloco 6 parcial; Bloco 7 não iniciado. Detalhes e decisões pendentes: `docs/plano-conclusao.md` e `docs/matriz-requisitos.md`.

| Caminho | O que é | Situação |
|---|---|---|
| `AGENTS.md`, `standards/` | Regras do projeto, baseline de segurança e política de agentes | Governança (alteração só com autorização humana) |
| `packages/agent-catalog/agents.json` | **Fonte única** dos metadados dos nove agentes | Governança |
| `packages/agent-catalog/instructions/<id>.md` | **Instruções neutras** de cada agente; as únicas carregadas pelo runtime | Governança |
| `packages/agent-catalog/adapters/codex/instructions/<id>.md` | Cópia **legada congelada** das instruções do Codex; fonte exclusiva dos TOMLs | Governança; temporário |
| `packages/agent-catalog/adapters/codex/instruction-differences.json` | 14 diferenças aprovadas entre legado e neutro (parágrafo, SHA-256, justificativa) | Governança; temporário |
| `packages/agent-catalog/adapters/codex/layout.json` | Cabeçalhos e final de arquivo dos TOMLs antigos, usados só pelo adaptador Codex | Temporário |
| `packages/agent-catalog/src/` | Tipos, validação do catálogo e renderização dos adaptadores (puro, sem Node) | Implementado |
| `packages/orchestrator/src/` | Orquestrador determinístico do Bloco 5A (ADR 0003, seção 7): vocabulário v2 com H1 (K2–K6), roteamento para `plan`/`clarification`/`forbidden` e plano de até 5 agentes; puro (sem Node, rede, relógio ou acaso), sem execução; usado pelo runtime (rotas de chat) e pelo chat DEMO local do dashboard | Implementado (5A, passos 4 e 13.5: `rulesVersion` 4); testes em `packages/orchestrator/test/`, executados diretamente pelo CI (passo "Orchestrator tests"); tipos dos testes verificados pelo typecheck do runtime |
| `packages/contracts/src/` | Contrato de eventos (envelope, hierarquia, versões), contrato da API REST/SSE, status do runtime (`status.ts`) e snapshot público e índice (`publicSnapshot.ts`) | Implementado; ainda sem produtor real de eventos |
| `.gitattributes` | Força LF no catálogo neutro e nos adaptadores gerados (paridade byte a byte em clones Windows) | Implementado |
| `scripts/generate-agent-adapters.mjs` | Gera/confere os adaptadores (`--check` / `--write`) | Implementado |
| `.codex/agents/*.toml` | Adaptador **temporário** do Codex, gerado pelo catálogo | Gerado; não editar à mão |
| `apps/dashboard/src/data/agentCatalog.ts` | Cópia do catálogo para o dashboard, sem instruções | Gerado; não editar à mão |
| `apps/dashboard/` | Dashboard React + Vite + Three.js; fontes DEMO (padrão do build e do Pages), LOCAL (`npm run dev:local`) e PUBLICADO (`npm run build:published`) | Mantido; Bloco 4 implementado |
| `apps/dashboard/src/services/agents/` | `AgentProvider` e `DemoAgentProvider` | Mantido |
| `apps/dashboard/src/services/observability/` | `RuntimeAgentProvider` (REST + SSE por fetch, reconexão), `PublishedSnapshotProvider`, `DemoDataProvider`, leitor SSE, rótulos e escolha da fonte | Implementado e testado localmente |
| `apps/dashboard/src/features/observability/` | Painel "Saúde do runtime" e painel de eventos reais | Implementado |
| `apps/dashboard/src/services/chat/` | Provedores do chat: `RuntimeChatProvider` (LOCAL, valida tudo pelo contrato, idempotência, eventos SSE, reinício do runtime), `DemoChatProvider` (só `npm run dev`; orquestrador e Permission Engine no navegador, em memória) e `UnavailableChatProvider` (PUBLICADO e builds) | Implementado (5A, passo 9); testes `chat.test.ts`, `chatProxy.test.ts` |
| `apps/dashboard/src/features/chat/` | Tela "Conversas": lista, histórico (`role="log"`), envio, cartão do plano (prévia não executável, só "Cancelar"), filtro de planos; destaque "Proposto no plano" no escritório 3D | Implementado (5A, passo 9); teste de renderização `chatUi.test.ts` |
| `apps/dashboard/vite.config.ts`, `apps/dashboard/proxyGuard.ts` | Proxy local `/runtime-api` (só em `dev:local`): guarda com lista fechada de rotas de chat, `Host`/`Origin` fixos (K9), token de leitura ou de escrita por rota (escrita só com o chat ligado no processo do Vite), logs de erro sem URL (K11); CSP por modo; `fs.allow` para os contratos | Implementado (5A, passo 8); testes `proxyGuard.test.ts` e `chatProxy.test.ts` |
| `apps/dashboard/scripts/check-bundle.mjs` | Verificação do bundle: sem proxy local, loopback, tokens (leitura e escrita), nomes das variáveis do chat, rotas de chat, cabeçalho de idempotência nem o orquestrador; `connect-src` conforme o modo | Implementado; no CI |
| `apps/publisher/` | Publisher: coleta do runtime, lista de permissão, parser estrito, varredura, ensaio em `out/` (ignorado), cópia com confirmação; sem git e sem credencial | Implementado e testado localmente |
| `apps/runtime/src/models/` | Model Gateway (Ollama, OpenAI, Anthropic), configuração `AGENTES_*`, guarda de saída, registro de uso | Implementado; desativado por padrão; sem rota HTTP e sem chamador |
| `apps/runtime/src/version.ts` | Versão exposta em `/api/status` | Implementado |
| `docs/architecture/adr-0002-observabilidade-e-publicacao.md` | Decisão de observabilidade e publicação pública | Aceito; pendente de revisão humana |
| `docs/architecture/adr-0003-bloco-5-chat-orquestrador.md` | Especificação do Bloco 5 (chat, Task Manager, orquestrador; 5A sem execução, 5B bloqueado) | Aceita (rev. 6) em 2026-12-14; decisões H1–H6 na seção 13.4; 5A implementada e testada localmente em 2026-12-16 (seção 13.5), aguardando revisão humana |
| `docs/architecture/adr-0003-revisao-tecnica.md` | Relatório técnico da revisão 6 da ADR 0003 | Registro; não é revisão independente |
| `docs/architecture/adr-0005-governanca-unificada.md` | Análise de impacto e proposta para A-M3 e R-01–R-03: fonte única de governança, escrita e leitura por permissão, R-03 por construção (com ensaio real no Windows), matriz dos nove agentes atual × proposta | **Proposta** (rev. 2, 2026-12-17), não aceita (G1 pendente de aceite humano após a revisão final); G2–G7 implementados em parte; escopos de `coordinator`/`developer` alterados com autorização humana |
| `docs/observability-contracts.md`, `docs/model-gateway.md`, `docs/public-snapshots.md`, `docs/roadmap.md` | Contratos, configuração de provedores, procedimento de snapshots, estado consolidado | Documentação |
| `apps/runtime/src/config.ts` | Configuração por ambiente: token, loopback, origens; isolamento fixo em desativado | Implementado; governança |
| `apps/runtime/src/chat/`, `apps/runtime/src/tasks/`, `apps/runtime/src/storage/unitOfWork.ts` | Núcleo do chat da 5A (ADR 0003, seções 4.2, 4.3 etapas 8–11, 5.4, 6.3 e 9): `chatService`, ConversationStore, IdempotencyStore, rate limiter, PlanRepository, Task Manager restrito e Unit of Work; texto só no ConversationStore. `chatRoutes.ts` (rotas da lista fechada, etapas 5–6, despacho síncrono) e `cursor.ts` (cursor HMAC com chave por inicialização) | Implementado (5A, passos 5 e 7); ligado ao servidor **só com `AGENTES_RUNTIME_CHAT_ENABLED=true`**; testes em `apps/runtime/test/chatCore.test.ts`, `chatHttp.test.ts` e `forkBenchmark.test.ts` |
| `apps/runtime/src/catalog.ts` | Carrega `packages/agent-catalog` (sem links, falha fechada) | Implementado |
| `docs/architecture/adr-0004-bloco-5b-execucao-controlada.md` | Especificação do Bloco 5B: aprovação humana, laço do agente no runtime com ferramentas fechadas e Permission Engine em toda ação (A1), contêiner só para comandos fixos, changeset, aplicação por patch feita pela pessoa | **ACEITA em 2026-12-23** (revisão 2, blob `ab4946d`; registro na seção R11), com a **S20 atrás de portão próprio, fechado**. ADRs 0005, 0006 e 0007 continuam propostas. A revisão 1 fica no Anexo A; a branch `docs/adr-0004-execucao-5b` foi mantida (Z16) |
| `docs/architecture/adr-0006-sandbox-docker.md` | Sandbox com Docker (escolhido por testes reais), transporte por tar, Approval Service, Workspace Manager, changeset; situação de I01–I30 | **Proposta** (2026-12-17), não aceita; execução real desativada |
| `docs/plano-conclusao.md` | Plano de conclusão e prontidão: estado, ensaio integrado local, análise de G5/Z5/L6/R-06, validação remota do CI, planos dos Blocos 5B, 6 e 7, decisões humanas pendentes | Planejamento (2026-12-18); não autoriza implementação |
| `docs/matriz-requisitos.md` | Matriz única de requisitos (estado, teste, critério, pendência) e achados da revisão independente de 2026-12-18 | Documentação (2026-12-18) |
| `apps/runtime/src/sandbox/`, `apps/runtime/src/workspace/`, `apps/runtime/src/approval/` | Sandbox Runner (Docker, desativado); lançador do laço em contêiner sem rede (`loopContainer.ts`, Adendo 4, só em testes); tar estrito, workspace pela árvore Git, changeset validado pelo Permission Engine, aprovação humana de uso único | Implementado e testado, sem rota nem chamador de produção; governança |
| `apps/runtime/src/permissions/` | Permission Engine (negação por padrão) e validação de caminhos/globs | Parcial: decide e é testado, mas nenhum executor aplica as decisões; listas de governança, caminhos restritos e leitura negada importadas da fonte única `packages/agent-catalog/src/governance.ts` (A-M3: listas corrigidas em 2026-12-17, ADR 0005, sem efeito operacional enquanto não houver executor); governança |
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
| `apps/dashboard/test/*.test.ts` | Provedores DEMO/LOCAL/PUBLICADO, SSE, reconexão, offline, fonte, integração com o runtime real; guarda do proxy e proxy real com chat (passo 8); provedores e tela do chat (passo 9) | Sim (executado no CI remoto desde a run `49417035013`) |
| `scripts/chat-contract.test.mjs` | Contrato de chat 1.0 (DTOs, limites, política de caracteres invisíveis A7) | Sim |
| `packages/orchestrator/test/*.test.ts` | Matriz de casos e propriedades do orquestrador (`rulesVersion` 4) | Sim |
| `apps/runtime/test/chat*.test.ts`, `eventStore.test.ts`, `forkBenchmark.test.ts` | Núcleo e rotas HTTP do chat, idempotência, concorrência, capacidade (A3), erros (A6), R-05, assinantes SSE | Sim |
| `apps/runtime/test/ioBoundary.test.ts` | Fronteira de E/S do runtime (ADR 0005, G-05), pelo compilador do TypeScript: grafo de importações a partir de `apps/runtime/src`, símbolos do Node por arquivo, globais e propriedades de `process` em listas exatas, especificadores relativos em formato seguro, sem `import()`, declarações ambiente nem o nome `constructor` (exceto em contornos por chave calculada). Detector de mudanças acidentais e de contornos conhecidos, não barreira (limites na ADR) | Sim (pelo `npm test` do runtime) |
| `apps/runtime/test/governanceCatalog.test.ts` | V-I10 no catálogo do runtime (ADR 0006, seção 8): leitura só de `agents.json` e `instructions/<id>.md`, sem link, junction, hardlink ou caminho fora da raiz; arquivo de governança | Sim (pelo `npm test` do runtime; ainda não executado no CI remoto) |
| `apps/dashboard/scripts/check-bundle.mjs` | Bundles DEMO e PUBLICADO sem proxy local, loopback ou token; CSP | Sim (executado no CI remoto desde a run `49417035013`) |
| `node scripts/generate-agent-adapters.mjs --check` | Paridade dos adaptadores e diferenças aprovadas | Sim |

Verificação de tipos dos pacotes (usa o TypeScript já instalado no dashboard):

```text
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/contracts/tsconfig.json
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/agent-catalog/tsconfig.json
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/orchestrator/tsconfig.json
```
