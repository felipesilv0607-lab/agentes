# ADR 0003 — Bloco 5: chat, Task Manager e orquestrador (especificação técnica)

**Status:** **aceita** pelo responsável humano em 2026-12-14 (decisão H5), **revisão 6**, como arquitetura de referência do Bloco 5, com todas as condições e restrições desta revisão. Aceitar não significa que os componentes estejam implementados ou testados: o estado de cada um está no `docs/roadmap.md`. As decisões humanas estão na seção 13: D1–D8 (13.1), Q1–Q4 (13.2, aprovadas em 2026-11-26 com condições) e H1–H6 (13.4, decididas em 2026-12-14). O relatório técnico da revisão 6 está em `docs/architecture/adr-0003-revisao-tecnica.md`. A base citada abaixo (`d079d09`) é a da redação da revisão 6; a implementação parte da base integrada dos Blocos 1–4.
**Base:** leitura do repositório na branch `feat/runtime-blocks-1-2`, HEAD `d079d09`, com alterações locais dos Blocos 3 e 4 e do redesign do dashboard ainda não commitadas (56 entradas em `git status` em 2026-11-26, confirmadas em 2026-11-27).
**Escopo:** chat integrado ao dashboard, gestão de conversas e tarefas e seleção automática dos nove agentes por um orquestrador determinístico, **sem execução de agentes**.
**Relacionado:** ADR 0001 (runtime próprio), ADR 0002 (observabilidade e publicação), `docs/event-contract.md`, `docs/observability-contracts.md`, `docs/model-gateway.md`, `standards/SECURITY-BASELINE.md`, `standards/AI-AGENT-POLICY.md`.

Legenda de estado:

| Marca | Significado |
|---|---|
| **[IMPL]** | Implementado atualmente (com testes), conforme o repositório |
| **[PROP]** | Proposto neste documento; ainda não existe código |
| **[NÃO]** | Não implementado e fora da proposta desta etapa |
| **[BLOQ]** | Bloqueado por segurança (A-M3, R-01, R-02, R-03, executores, isolamento) |
| **[HIP]** | Hipótese ou estimativa ainda não verificada por teste ou medição |

Espaços de identificadores (não confundir): **R1–R17** são decisões técnicas desta ADR (seção 2); **R-01–R-06** são achados da auditoria humana dos Blocos 1 e 2 (ADR 0001). **T01–T42** são casos do roteador (7.9); **V01–V24** são áreas do plano de testes (14); **K1–K19** são achados da revisão 6 (18.2).

Histórico de revisões:

| Data | Revisão |
|---|---|
| 2026-11-24 | 1 — análise e proposta inicial |
| 2026-11-24 | 2 — decisões D1–D8 registradas; requisitos de atomicidade, negações, isolamento e cancelamento |
| 2026-11-24 | 3 — consolidação: texto único sem versões anteriores misturadas; D6/D7 resolvidas de forma única; condições de segurança da reversão explicitadas; regra de precedência objeto × verbo nas negações; exemplo do fluxo alinhado às regras de pontuação; numeração e referências revisadas |
| 2026-11-26 | 4 — correção da auditoria P1–P16: léxico e normalização (`no`, `pelo menos`, `salvo`, `e-mail`, `revisão`, termos de interface), classes de termo e pesos, precedência de negação/exceção/alteração, efeito das exclusões sobre agentes, limites do plano, remoção de `unsupported`, schemas completos (SSE, `IntentMatch`, páginas), cursores, ordem do cancelamento e `428 version-required`, escopo do flag de chat, relação `orchestrator`/`system:orchestrator`, proveniência de R12, testes |
| 2026-11-26 | 5 — auditoria arquitetural (A1–A6, M1–M15, B1–B11; os casos da matriz da auditoria passam a se chamar T01–T42 para não colidir com M1–M15) e auditoria complementar (N1–N9), rastreadas na seção 18; Q1–Q4 registradas como decisões aprovadas com condições; algoritmo de construção do plano; vocabulário v2 do roteador (omissão, verbos genéricos, análise, publicação, nomes de agentes, idioma); revisão de segurança obrigatória também com termo sensível negado; Unit of Work por estágio e publicação; ordem única de processamento das escritas; token de escrita como escopo do chat (leitura e escrita); idempotência com validade de 15 min; status 2.0 com postura separada da 1.0; prévia não executável; matriz obrigatória T01–T42 |
| 2026-11-27 | 6 — auditoria final antes da 5A (achados K1–K19, seção 18.2): ordem de processamento com o chat desligado alinhada a R11 e ao servidor atual (405/401/404, não 404 incondicional); `fork()` com cópia de cada estado de agregado; cabeçalhos duplicados nas rotas de chat; identificadores V01–V24 no plano de testes e linha de rate limiting; arquivos e testes afetados completados; novos riscos (log do proxy, token de escrita herdado pelo Publisher, chat DEMO no Pages); pendência H6. **Regras do roteador não alteradas**: contradições e lacunas do vocabulário v2 registradas como notas para H1 (K2–K6) |

## 1. Diagnóstico da arquitetura atual

Evidência observada no código em 2026-11-26 (leitura, sem execução de testes).

| Componente | Estado | Observação relevante para o Bloco 5 |
|---|---|---|
| Catálogo neutro (`packages/agent-catalog/agents.json`) | **[IMPL]** | 9 agentes com `id`, `team`, `accessMode`, `writeScope`, `responsibilities` (3 frases cada) e `description`. Não há vocabulário de competências: a seleção automática precisa de tabela própria (seção 7). O `writeScope` de `qa-engineer` cobre só `scripts/**/*.test.mjs` e `apps/dashboard/src/**/*.test.ts(x)`; todos os testes reais estão em `apps/*/test/**` (relevante para a 5B). Arquivo de governança. |
| Contrato de eventos 1.0 (`packages/contracts/src/events.ts`, `docs/event-contract.md`) | **[IMPL]** (validação estrutural) | Tipos `task`, `assignment`, `execution`, `result`, `evidence`, `review`, `blocker`. `task` exige `state` e `created_at`; `ended_at` obrigatório em `cancelled`. `assignment` exige `assignment_id`, `agent_id`, `role`, `state`, `assigned_at`. Proíbe guardar prompts e respostas. Não há tipos de conversa ou mensagem. |
| `VersionTracker` (`packages/contracts/src/versionTracker.ts`) | **[IMPL]** | Closure com `Map`s internos e só `register`; **não há cópia, bifurcação nem restauração** (linhas 61–107). |
| Hierarquia de tarefas (`hierarchy.ts`) | **[IMPL]** | `validateTaskHierarchy` detecta raiz inválida, pai ausente e ciclos. |
| API REST/SSE (`apps/runtime/src/http/server.ts`) | **[IMPL]** | Somente `GET`/`OPTIONS` (preflight só para GET); corpo recusado; **um único token Bearer**; `Host` validado; `Origin` validada **quando presente**; caminho canônico; limites de URL, cabeçalhos, conexões (128) e streams SSE (16). O SSE emite só `agents.snapshot` e `heartbeat` e assina apenas o estado dos agentes. |
| Nomes SSE (`packages/contracts/src/api.ts`) | **[IMPL]** | `SSE_EVENT_NAMES` fixo; `scripts/contracts-package.test.mjs:148` exige exatamente os dois nomes atuais. |
| Event Store (`apps/runtime/src/events/eventStore.ts`) | **[IMPL]** | Em memória, append-only, validado pelo contrato, deduplicação e versões por agregado, 64 KiB por evento, capacidade padrão 10 000 (falha fechada). Grava **um evento por vez** e **notifica os assinantes dentro de `append`** (linhas 81–87); não há lote nem estágio. |
| Estado dos agentes (`state/agentState.ts`) | **[IMPL]** | Todos em `resting`; `update` existe, sem chamador. |
| Permission Engine (`permissions/engine.ts`) | **[IMPL] parcial** | Só decide; nenhum executor o consulta. Nega publicação (`commit`, `push`, `pull-request`, `deploy`, `workflow-dispatch`, `release`), escrita no repositório original, `execute`, `network` e `model`; nega escrita isolada por `isolation-unavailable` **antes** de avaliar governança; leitura de caminho seguro é **permitida**. A-M3, R-01, R-02 e R-03 abertos. |
| Model Gateway (`models/`) | **[IMPL] desativado** | Sem rota HTTP e sem chamador. Não é usado no Bloco 5A. |
| Contrato de status 1.0 (`status.ts`) | **[IMPL]** | Postura fixa com `control: "read-only-api"`; o runtime passa o próprio status pelo parser e responde 500 se a postura divergir (S-06). |
| Snapshot público 1.0 (`publicSnapshot.ts`) | **[IMPL]** | **Importa `parseSecurityPosture` e `SECURITY_POSTURE` de `status.ts`**: qualquer mudança neles altera o contrato público. |
| Publisher (`apps/publisher`) | **[IMPL]** | Coleta `/health`, `/api/agents`, `/api/state`, `/api/status`, `/api/events` com o token de leitura; `parseRuntimeStatus` aceita só 1.0 (`collect.ts:87`); publica total, contagem por tipo e até 50 itens de eventos com `agentId` vindo de `actor_agent_id`. |
| Dashboard (DEMO/LOCAL/PUBLICADO, proxy com guarda) | **[IMPL]** | A guarda aceita somente GET com `x-agentes-dashboard: 1`, `Origin` e `Sec-Fetch-Site` **se presentes**; o proxy remove `Origin` antes do runtime (`vite.config.ts:79`). `RuntimeAgentProvider` aceita só status 1.0 (`:160`) e ignora nomes SSE desconhecidos (`:220-225`). Eventos do inspetor usam `actor_agent_id` (`health.ts:51`). |
| Cena 3D | **[IMPL]** | Uma estação por agente recebido (`officeLayout.ts:37`); animação derivada só de `status` (`AgentCharacter.tsx`); testes de layout e enquadramento para nove agentes. |
| Espaço "Tarefas e conversa" (inspetor) | **[IMPL] só visual** | Bloco sem função, com texto de "etapa futura" (`VirtualOffice.tsx:216-222`). |
| Chat, gerenciadores de conversa, mensagem e tarefa, Orchestrator, Agent Routing | **[NÃO]** | Nada existe. |
| Agent Engine, Tool Registry, executores, isolamento | **[BLOQ]** | Dependem de A-M3, R-01, R-02, R-03, Docker e autorização por tarefa. |

Inconsistências documentais fora desta ADR (correção proposta na seção 16.3): `docs/roadmap.md` e `README.md` ainda descrevem a cena 3D com "quatro estações" e o Bloco 5 como um todo bloqueado; ADR 0002 (linha 182) diz que eventos de tarefas dependem de A-M3/R-01–R-03, o que não vale para os eventos de planejamento da 5A.

## 2. Decisões técnicas da proposta

As decisões humanas (D1–D8, Q1–Q4) e seus status estão **somente** na seção 13. A coluna "Origem" indica de qual decisão humana cada item decorre, ou se é proposta técnica.

| ID | Decisão técnica | Motivo | Origem |
|---|---|---|---|
| R1 | Bloco 5 dividido em **5A** (conversas, mensagens, planejamento e orquestração determinística) e **5B** (aprovação e execução) **[BLOQ]**. | Chat e orquestração sem depender dos bloqueios; execução continua bloqueada. | D1 |
| R2 | O orquestrador é um **componente do runtime**, não um dos nove agentes; aparece no chat como "Orquestrador" (`system:orchestrator`), nunca como `coordinator`. | Não confundir o papel `coordinator` (catálogo) com o roteador. | Proposta técnica |
| R3 | Orquestração **determinística e local** em módulo puro `packages/orchestrator`, com a tabela de roteamento no mesmo pacote, validada contra o catálogo. Sem modelo, sem leitura de arquivos, sem rede. | Model Gateway desativado; R-02. | D2 |
| R4 | **Contrato de eventos 1.0 reutilizado** sem novos tipos nem estados: plano = tarefa raiz e subtarefas `planned` + atribuições `proposed`. | Não cria sistema paralelo nem quebra consumidores. | Proposta técnica |
| R5 | **Texto das mensagens fora do Event Store**, em `ConversationStore`; eventos com referências opacas e sem `actor_agent_id`. | Seção 8 do contrato de eventos; o inspetor e o Publisher usam `actor_agent_id`. | Proposta técnica |
| R6 | **`AGENTES_RUNTIME_WRITE_TOKEN`** separado do token de leitura; o Publisher nunca o recebe. | Menor privilégio. | D3 |
| R7 | **Persistência em memória** com limites, falha fechada e reinicialização explícita; interfaces prontas para PostgreSQL. | Sem decisão de banco nesta etapa. | D8 |
| R8 | O **`status` do agente não muda por causa de um plano**; agentes propostos recebem só o destaque "proposto no plano", calculado no dashboard. | Plano não é atividade. | Proposta técnica |
| R9 | **Nenhuma transição de execução na 5A**: o Task Manager recusa aprovação, `queued` e `running`. | Estados não são habilitados só por existirem no contrato. | D1 |
| R10 | **PUBLICADO sem chat.** **DEMO** com orquestrador local, sem persistência e sem execução, claramente rotulado. | Site público somente leitura (ADR 0002); sem ações, o risco de clickjacking no Pages continua aceito. | D4, D5 |
| R11 | **Chat desativado por padrão** (`AGENTES_RUNTIME_CHAT_ENABLED=false`, lido só na inicialização). Só as rotas novas de chat dependem do flag; desativado, o runtime se comporta exatamente como hoje. | Base da compatibilidade de status (seção 12.2). | D6, Q2 |
| R12 | **Unidade de trabalho por estágio e publicação** (seção 4.2) para toda escrita que toca mais de um armazenamento. | Atomicidade. | Requisito de atomicidade da revisão 2; atende à condição de D8 sobre tratamento explícito de falhas, mas **não** é decisão originada de D8 |
| R13 | **Eventos de planejamento com `source` próprio** (`agentes://runtime/planning`) e **Publisher em falha fechada** diante deles e do status 2.0. | Nenhum dado de planejamento no snapshot público (seção 12.2). | D6, D7, Q2 |
| R14 | **Prévia de permissão nunca é autorização**; na 5A a prévia é sempre não executável (`executable: false`). | Requisito de segurança (seção 8). | Proposta técnica (requisito da revisão) |
| R15 | **O token de escrita é o escopo do chat inteiro**: todas as rotas de chat (leitura e escrita) e os eventos SSE de chat exigem o token de escrita; o token de leitura continua só para observabilidade. | O Publisher, que tem o token de leitura, não pode ler texto de conversas (achado M7). | Proposta técnica, em extensão de D3 |
| R16 | **Status 2.0 com postura própria** (`SECURITY_POSTURE_V2`), sem alterar `SECURITY_POSTURE`/`parseSecurityPosture` da 1.0, que o snapshot público reutiliza. | Contrato público inalterado por construção (achado N1). | D6, Q2 |
| R17 | **Roteador conservador**: qualquer leitura não coberta pelas regras resulta em `clarification`; nenhuma negação pode virar inclusão nem exclusão de revisão obrigatória. | Achados A2, A3. | Q3 |

## 3. Arquitetura proposta (5A)

### 3.1 Componentes

Todos **[PROP]**, exceto os marcados **[IMPL]**.

| Componente | Responsabilidade | Interface principal | Depende de |
|---|---|---|---|
| **Chat Service** (rotas HTTP) | Executa a ordem de processamento da seção 4.3; serializa respostas pelo contrato | Rotas da seção 5.1 | Conversation Manager, Message Manager, Orchestrator, Task Manager, Unit of Work, RateLimiter |
| **Conversation Manager** | Criar, listar e consultar conversas; aplicar limites; validar a posse (`conversationId`) de mensagens, tarefas e planos | `ConversationRepository` | `ConversationStore` |
| **Message Manager** | Normalizar e validar texto; **estagiar** mensagens do usuário e do orquestrador; sequência por conversa | `stageMessage`, `listMessages` | `ConversationStore` |
| **Orchestrator** | Chamar o Agent Routing, construir o plano (seção 7.6), produzir a resposta textual por modelos fixos (sem IA) | `orchestrate(input) → OrchestrationResult` (puro) | Agent Routing, catálogo |
| **Agent Routing** | Normalizar, segmentar em cláusulas, determinar polaridade, classificar intenções e modos, derivar restrições e exclusões | `route(text, catalog, rules) → RoutingResult` (puro) | Tabela de regras, catálogo **[IMPL]** |
| **Task Manager** | Produzir **rascunhos** de eventos `task`/`assignment` (contrato 1.0), projetar o estado das tarefas, aplicar a tabela de transições (seção 9) | `stagePlanTasks`, `stageCancel`, `get`, `list` | Event Store **[IMPL]**, `validateTaskHierarchy` **[IMPL]** |
| **Event Engine** | Gerar `event_id`, `source`, versões de agregado e timestamps dos rascunhos | `draft(...)` | — |
| **Unit of Work** | Estágio, validação cruzada, publicação e notificação entre os quatro armazenamentos (seção 4.2) | `stage(...) → StagedUnit`, `publish()` | EventStore, ConversationStore, PlanRepository, IdempotencyStore |
| **Armazenamentos** | `EventStore` **[IMPL]** (+ `stageBatch`/`publishStaged`/`notifyPublished` **[PROP]**), `ConversationStore`, `PlanRepository`, `IdempotencyStore` (memória) | `stage*` / `publish*` | `VersionTracker` com `fork()` **[PROP]** |
| **Permission Engine** (integração) | Somente a regra que a escrita futura receberia, para exibição (seção 8) | `evaluate(agentId, action)` **[IMPL]** | Permission Engine **[IMPL]** |
| **Agent Engine**, **Tool Registry** | Execução e ferramentas | — | **[BLOQ]** (5B/6) |

### 3.2 Regras de fronteira

- Orchestrator e Agent Routing não acessam disco, rede, Model Gateway nem armazenamentos: recebem dados e devolvem dados.
- Só a Unit of Work publica gravações; gerenciadores apenas estagiam.
- Nenhum componente da 5A chama `state.update` (R8).
- Nenhum componente aceita uma prévia de permissão como entrada (R14).
- Nenhum evento de planejamento tem `actor_agent_id` (R5).

### 3.3 Diagrama de componentes

```text
 NAVEGADOR (dashboard, modo LOCAL)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ Conversas (nova tela) ── ChatProvider ──┐    RuntimeAgentProvider [IMPL] │
 │ Plano/Tarefas ─ Inspetor ─ Escritório 3D │    (estado, status, eventos)  │
 └──────────────────────────────────────────┼──────────────▲───────────────┘
              GET/POST /runtime-api/...     │              │ SSE (mesmo stream)
 VITE DEV (loopback) ───────────────────────▼──────────────┼───────────────┐
 │ guarda do proxy [IMPL p/ GET; PROP p/ chat em lista fechada]            │
 │ token de LEITURA: observabilidade · token de ESCRITA: chat e stream     │
 │ remove Origin antes do runtime [IMPL]                                   │
 └───────────────────────────────────────────┬─────────────────────────────┘
 RUNTIME 127.0.0.1:8787 (rotas de chat só com AGENTES_RUNTIME_CHAT_ENABLED=true)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ HTTP [IMPL] ── Chat Service [PROP] ── RateLimiter [PROP]                  │
 │      ┌─────────────┬──────────────────┐                                  │
 │      ▼             ▼                  ▼                                  │
 │ Conversation/   Orchestrator ──► Agent Routing ──► regras + catálogo     │
 │ Message Mgr     [PROP, puro]      [PROP, puro]       [catálogo IMPL]     │
 │ [PROP]             │ regra de escrita ──► Permission Engine [IMPL]       │
 │      │             ▼                                                     │
 │      │        Task Manager + Event Engine [PROP] (rascunhos)             │
 │      ▼             ▼                                                     │
 │  ┌─ Unit of Work [PROP]: estagiar → validar → publicar → notificar ────┐ │
 │  │ ConversationStore · PlanRepository · IdempotencyStore · EventStore   │ │
 │  │ (memória, PROP)     (memória, PROP)  (memória, PROP)  [IMPL + lote]  │ │
 │  └─────────────────────────────┬─────────────────────────────────────────┘ │
 │                                ▼ somente após publicação integral        │
 │            SSE (só streams com token de escrita): chat.message, task.updated │
 │ Agent Engine · Tool Registry · executores · Model Gateway → [BLOQ]       │
 └──────────────────────────────────────────────────────────────────────────┘
```

## 4. Fluxo de criação de mensagens e tarefas (5A)

### 4.1 Fluxo

1. A pessoa digita "Adicione validação de e-mail no cadastro e garanta testes" na tela Conversas (modo LOCAL).
2. O dashboard envia `POST /runtime-api/api/conversations/{cid}/messages` com `Idempotency-Key` (UUID gerado no navegador), `Content-Type: application/json` e `x-agentes-dashboard: 1`. O navegador envia `Origin` em todo POST.
3. A guarda do proxy confere rota e método na lista fechada, `Host` igual a `127.0.0.1:<porta do servidor>`, `Origin` **presente** e igual à origem fixa `http://127.0.0.1:<porta>`, `Sec-Fetch-Site: same-origin` **obrigatório** (K9), `Content-Type: application/json`, `Content-Length` ≤ 32 KiB, sem `Transfer-Encoding` e sem consulta; remove `Origin`, `Cookie`, `Authorization` e o cabeçalho próprio e injeta o **token de escrita** (`apps/dashboard/proxyGuard.ts`, `vite.config.ts`; passo 8).
4. O runtime executa a ordem de processamento da seção 4.3. No caminho do proxy, o runtime não recebe `Origin` (ADR 0002, S-03): a barreira contra outras páginas é a guarda do proxy; o runtime continua recusando `Origin` fora da lista quando ela vem presente (cliente direto).
5. O Message Manager normaliza o texto e **estagia** a mensagem do usuário.
6. O Agent Routing (seção 7) normaliza "e-mail" para `email`, classifica a mensagem como `pt` e trata "no" ("no cadastro") como contração. Uma única cláusula afirmativa: "adicione" é verbo genérico (seção 7.2) e seu objeto, na janela de 6 tokens, são tópicos de `security` ("validação", "email"), que não é intenção de artefato; logo `implement` recebe 2 pontos. `security` soma 1 + 1 = 2. "testes" fica fora da janela do verbo e é só tópico de `test` (1 ponto, abaixo do limiar); "garanta" e "cadastro" não estão no vocabulário. Plano (seção 7.6): principal `developer` (implementação); auxiliares `qa-engineer` (testes) e `code-reviewer` (revisão, também obrigatória); `security-reviewer` como principal de `security` (também obrigatória por `email`); com 4 agentes distintos, `coordinator` para consolidar. Total: 5 agentes e 5 passos, no limite da seção 7.7.
7. O Orchestrator monta o plano (DAG), a prévia de cada passo (seção 8) e redige a resposta por modelos fixos.
8. O Task Manager e o Event Engine produzem os **rascunhos** de eventos: raiz `planned`, uma subtarefa `planned` e uma atribuição `proposed` por passo (11 eventos), todos com `source = agentes://runtime/planning` e sem `actor_agent_id`.
9. A Unit of Work estagia, valida, publica e notifica (seção 4.2). Qualquer falha devolve erro sem deixar nada gravado.
10. A resposta `201` traz a mensagem do usuário, a resposta do orquestrador e o `taskId` raiz. Só após a publicação integral o SSE emite `chat.message` (×2) e `task.updated` (`created`), e só para streams autenticados com o token de escrita.
11. O dashboard mostra o cartão do plano com o aviso "Execução indisponível nesta etapa: executores bloqueados (A-M3, R-01, R-02, R-03)". Os agentes propostos ganham destaque "proposto" no escritório 3D.
12. A pessoa pode **cancelar** o plano (seção 9.2) ou reformular. Aprovar e executar não existem na 5A **[BLOQ]**.

### 4.2 Atomicidade por estágio e publicação — **[PROP], requisito a demonstrar por testes**

**Por que o código atual não basta (observado):** o `VersionTracker` não tem cópia nem restauração, e `EventStore.append` grava um evento por vez e notifica os assinantes na mesma chamada. Usar `append` em sequência deixaria eventos visíveis e notificados antes de mensagens e chaves de idempotência, e uma falha no meio não teria como ser desfeita. A 5A **não usa `append`** para planejamento; o caminho atual permanece para os demais produtores (hoje, nenhum em produção).

**Mecanismo (cópia na escrita):**

**Fase 1 — Estágio (sem efeitos visíveis).** Cada armazenamento calcula, a partir do estado atual (identificado por um contador `rev`), um `Staged<T>` imutável com tudo o que será publicado, ou devolve erro. Toda alocação, serialização e validação acontece aqui.

| Armazenamento | Estágio | Falhas possíveis |
|---|---|---|
| EventStore (`stageBatch`, nova) | Serializa cada evento uma vez, mede 64 KiB, valida o envelope, obtém `tracker.fork()` e registra o lote **na bifurcação**; monta os `StoredEvent` congelados com as próximas sequências; confere capacidade para o lote inteiro | Evento inválido, conflito de versão, duplicata divergente, capacidade |
| `VersionTracker.fork()` (nova, em `packages/contracts`) | Copia os índices sem copiar os eventos, que passam a ser congelados no registro. **Cópia de cada `AggregateState`** (K7): hoje o estado de agregado é um objeto mutável com `currentVersion` e os `Map`s `versions` e `pending` (`versionTracker.ts:55-59`), alterado no lugar por `register` (`:86-102`); copiar só o `Map` externo faria o registro na bifurcação alterar o tracker publicado e quebraria a restauração. A bifurcação cria um novo `AggregateState` (com novos `Map`s) para cada agregado, e um novo `eventsById` | — |
| ConversationStore | Valida a posse da conversa; calcula as próximas `seq`, contadores, total de texto e índices `(conversationId, seq)` e `(conversationId, taskId)` como novos objetos | Conversa inexistente, capacidade |
| PlanRepository | Valida o plano (DAG, limites, `validateTaskHierarchy`, mesma `conversationId` em todos os itens) e o novo índice | Plano inválido |
| IdempotencyStore | Calcula a nova tabela com a entrada `(rota, chave) → hash + resposta`, já sem as entradas expiradas | Capacidade |

**Fase 2 — Validação cruzada.** Toda tarefa referencia (`title_ref`) mensagem estagiada da mesma conversa; toda atribuição pertence a uma subtarefa do mesmo plano; o número de eventos corresponde ao plano (`1 + 2 × passos`); o `rev` de cada armazenamento ainda é o do estágio (verificação defensiva: pela condição 1 abaixo ela sempre vale; divergência → `409 concurrent-change`).

**Fase 3 — Publicação.** Em ordem fixa (EventStore → PlanRepository → ConversationStore → IdempotencyStore), cada armazenamento troca as referências do seu estado pelas do `Staged` e incrementa `rev`. A publicação **não aloca estruturas novas, não valida e não faz E/S**: só atribui referências preparadas na fase 1 (no EventStore, acrescenta as entradas já congeladas e substitui o tracker pela bifurcação). Cada `Staged` guarda as referências anteriores; se uma publicação lançar exceção (não esperado por construção), as anteriores são restauradas na ordem inversa. Se a restauração falhar ou não puder ser confirmada, o runtime entra em **modo de falha fechada do chat**: todas as rotas de chat (leitura e escrita) respondem `503 storage-inconsistent`, as rotas preexistentes continuam, o status 2.0 mostra `chat.mode: "fail-closed"` e uma linha é escrita em `stderr` só com o código do motivo (sem texto, títulos nem IDs). A recuperação exige reinicialização.

**Fase 4 — Notificação.** Só depois de todas as publicações: o EventStore chama os assinantes com as entradas publicadas (`notifyPublished`) e o SSE emite os eventos de chat. Falha de assinante não desfaz a unidade.

**Condições de correção** (cada uma é requisito de implementação e de teste, não propriedade existente):

1. **Pipeline síncrono:** da verificação de posse (seção 4.3, etapa 9), passando pela consulta de idempotência (etapa 10), até o fim da notificação não há `await`, temporizador nem E/S; o laço de eventos do Node não intercala outra requisição nesse trecho. Isso também elimina a corrida de duas requisições com a mesma chave.
2. **Ausência de leitores externos durante a unidade:** nenhuma leitura (rota GET, stream SSE, Publisher) observa os armazenamentos entre a primeira e a última publicação; garantido pela condição 1 e por não haver leitor síncrono registrado nos armazenamentos.
3. **Nenhuma notificação antes da publicação integral:** `publish*` nunca chama assinante; listeners e SSE só na fase 4.
4. **Restauração completa:** as referências guardadas cobrem todos os índices, sequências e versões: entradas e sequência do Event Store, tracker, `seq` e contadores por conversa, total de texto, índices de conversa e de tarefa, índice do PlanRepository e tabela de idempotência.

Custo **[HIP]**: `fork()` copia índices proporcionais ao número de eventos (até 10 000), inclusive um `AggregateState` por agregado (K7), a cada escrita; o teste de desempenho (V08) precisa medir, com o Event Store cheio, e fixar um limite antes de qualquer rota POST (passo 5 da seção 15.1). Se o limite não for atingido, a alternativa a avaliar é um registro de desfazer (undo log) no tracker publicado, sem bifurcação, mantendo as quatro condições acima.

Se uma mudança futura violar qualquer condição (por exemplo, E/S na publicação ou leitor síncrono), a abordagem precisa ser revista. Na implementação PostgreSQL (Bloco 7), a unidade passa a ser uma transação única com a mesma interface.

### 4.3 Ordem de processamento de toda rota de chat — **[PROP]**

A primeira falha encerra a requisição; nada é gravado antes da etapa 11.

**Só com o chat ativado.** Com `AGENTES_RUNTIME_CHAT_ENABLED` desligado, as rotas de chat não existem e a requisição percorre o pipeline atual sem nenhuma mudança (R11; K1). Hoje esse pipeline responde, para qualquer caminho inexistente: método diferente de GET/OPTIONS → `405` antes da autenticação (`server.ts:278`); preflight de POST → `403 preflight-not-allowed` (`:270`); GET com corpo → `400 body-not-allowed`; GET sem token válido → `401` (`:290-292`); GET com token → `404 not-found` (`:312`). O teste `apps/runtime/test/models.test.ts:296-298` já fixa esse comportamento (`POST /api/chat` → 405). Desligado, um POST de chat responde **405**, não 404.

| Etapa | Verificação | Falha |
|---|---|---|
| 1 | Defesas atuais, inalteradas: cabeçalhos de segurança, número e unicidade de cabeçalhos, `Host` de loopback, `Origin` na lista **se presente**, alvo e caminho canônicos | Códigos atuais (431, 400, 403, 414) |
| 2 | Rota e método (chat ativado): rota de chat com método errado → `405`; caminho que não é de chat segue o pipeline atual | 405 |
| 3 | Autenticação: rotas de chat exigem o token de escrita; token de leitura em rota de chat → `403 write-forbidden`; ausente ou inválido → `401` | 401, 403 |
| 4 | Rate limit (antes de ler o corpo; repetições idempotentes também contam) | `429` + `Retry-After` |
| 5 | Cabeçalhos (só POST): `Content-Type`, `Idempotency-Key` e `If-Match` não repetidos (o Node descarta em silêncio um `Content-Type` repetido e junta repetições de cabeçalhos próprios; `SINGLE_HEADERS`, `server.ts:73`, ainda não os inclui; K8); `Content-Type: application/json`; `Content-Length` presente e ≤ 32 KiB; sem `Transfer-Encoding`; `Idempotency-Key` presente e UUID; no cancelamento, `If-Match` presente e no formato `"<n>"` | 400 `duplicate-header`, 415, 413, 400 `idempotency-key-required` / `invalid-header`, `428 version-required` |
| 6 | Consulta (só GET): parâmetros, `limit`, cursor (seção 5.4) | `400 invalid-query` |
| 7 | Corpo (só POST): leitura com limite e `requestTimeout` atual; JSON | `400 invalid-json`, 413 |
| 8 | Schema do corpo e texto (seção 5.4) | `400 invalid-body` |
| 9 | Posse e isolamento: formato dos IDs, conversa existente, tarefa raiz pertencente à conversa (seção 6.3). **A partir daqui, tudo é síncrono (seção 4.2, condição 1)** | `404 conversation-not-found` / `task-not-found` |
| 10 | Idempotência (só POST): mesma chave na mesma rota e mesmo hash → resposta gravada, sem efeitos; hash diferente → `422 idempotency-key-reused` | 422 |
| 11 | Regras da rota (mensagem: roteamento e plano; cancelamento: seção 9.2), estágio, validação cruzada, publicação, notificação (seção 4.2) | 409, 412, 503 |

Somente respostas `2xx` são gravadas na idempotência; erros não são gravados, e a repetição com a mesma chave reexecuta as etapas.

## 5. Contratos e rotas propostos — **[PROP]; nenhuma rota é adicionada nesta etapa**

Novo módulo `packages/contracts/src/chat.ts` (arquivo de governança), `CHAT_SCHEMA_VERSION = "1.0"`, com parsers estritos no estilo de `api.ts` (chaves desconhecidas e `__proto__` recusados).

Somente as **rotas novas** de chat (todas as da seção 5.1 marcadas **[PROP]**) dependem de `AGENTES_RUNTIME_CHAT_ENABLED`: só existem com o valor `true` e, desativadas, respondem exatamente como qualquer caminho inexistente responde hoje (seção 4.3: `405` para POST, `401` sem token, `404 not-found` para GET autenticado). As rotas **preexistentes** (`/health`, `/api/agents`, `/api/state`, `/api/status`, `/api/events`, `/api/events/stream`) existem e respondem como hoje com qualquer valor da configuração; com o chat ativado, as únicas diferenças nelas são o status 2.0 (seção 12.2) e os novos nomes de evento no stream SSE, entregues só a streams com o token de escrita.

### 5.1 Rotas

| Método | Rota | Token | Corpo | Resposta | Observação |
|---|---|---|---|---|---|
| POST | `/api/conversations` | escrita | `{ "title"?: string }` | `201 ConversationDto` | `Idempotency-Key` obrigatório |
| GET | `/api/conversations?cursor=&limit=` | escrita | — | `200 ConversationPageDto` | mais recente primeiro; `limit` 1–50 (padrão 20) |
| GET | `/api/conversations/{cid}` | escrita | — | `200 ConversationDto` | |
| GET | `/api/conversations/{cid}/messages?cursor=&limit=` | escrita | — | `200 MessagePageDto` | crescente por `seq`; `limit` 1–100 (padrão 50) |
| POST | `/api/conversations/{cid}/messages` | escrita | `{ "text": string }` | `201 SendMessageResultDto` | `Idempotency-Key` obrigatório |
| GET | `/api/conversations/{cid}/tasks?state=&cursor=&limit=` | escrita | — | `200 TaskPageDto` | só tarefas raiz da conversa; `limit` 1–50 (padrão 20) |
| GET | `/api/conversations/{cid}/tasks/{tid}` | escrita | — | `200 TaskDto` | 404 se a tarefa não pertencer a `{cid}` |
| GET | `/api/conversations/{cid}/tasks/{tid}/plan` | escrita | — | `200 PlanDto` | idem |
| POST | `/api/conversations/{cid}/tasks/{tid}/cancel` | escrita | `{}` | `200 TaskDto` | `Idempotency-Key` + `If-Match: "<version>"` obrigatórios; seção 9.2 |
| GET | `/api/tasks?state=&cursor=&limit=` | escrita | — | `200 TaskPageDto` | visão global de tarefas raiz; cada item traz `conversationId`; `limit` 1–50 (padrão 20) |
| GET | `/api/events/stream` **[IMPL]** | leitura ou escrita | — | SSE | rota preexistente; `chat.message` e `task.updated` só para streams abertos com o token de escrita |
| POST | `/api/conversations/{cid}/tasks/{tid}/approve` | — | — | — | **[BLOQ]** (5B) |

Identificadores gerados pelo servidor com `crypto.randomUUID()` e prefixo (`conv_`, `msg_`, `task_`, `asg_`, `step_`); nunca contêm texto do usuário. Regex estrita por tipo; ID fora do formato → 404, sem eco do valor.

### 5.2 Schemas (resumo)

```ts
IntentId             "implement" | "fix" | "test" | "code-review" | "security" | "architecture" | "ci-cd"
                     | "documentation" | "accessibility-ux" | "coordination"
OutcomeReason        "publish-forbidden" | "mixed-language" | "ambiguous-exception" | "double-negation" | "ambiguous-negation"
                     | "no-intent" | "conflicting-intents" | "incompatible-constraint" | "plan-too-large"
ConversationDto      { schemaVersion; id; title: string | null; createdAt; updatedAt; messageCount; lastTaskId: string | null }
MessageDto           { schemaVersion; id; conversationId; seq; author: "user" | "orchestrator"; text; createdAt; taskId: string | null }
SendMessageResultDto { schemaVersion; userMessage: MessageDto; reply: MessageDto; taskId: string | null;
                       outcome: "plan" | "clarification" | "forbidden"; reason: OutcomeReason | null }
TaskDto              { schemaVersion; id; conversationId; state: TaskState; version; createdAt; endedAt: string | null; stepCount; agentIds: string[] }
PlanDto              { schemaVersion; taskId; conversationId; rulesVersion; mode: "change" | "analysis";
                       intents: IntentMatch[]; constraints: ConstraintDto[]; excluded: ExclusionDto[];
                       steps: PlanStepDto[]; notices: string[] }
IntentMatch          { intent: IntentId; mode: "change" | "analysis" | "review"; score: number; primary: boolean; matchedTerms: string[] }
ConstraintDto        { kind: "no-publish" | "no-test-changes" | "no-code-changes" | "no-doc-changes" | "no-ci-changes" | "read-only";
                       sourceTerms: string[] }
ExclusionDto         { intent: IntentId | "publish"; agentId: string | null; sourceTerms: string[];
                       overriddenBy: "mandatory-review" | null }
PlanStepDto          { id; taskId; order; phase: 1 | 2 | 3 | 4 | 5 | 6; agentId;
                       role: "primary" | "support" | "review" | "consolidation";
                       kind: "analysis" | "implementation" | "test" | "review" | "documentation" | "ci" | "consolidation";
                       dependsOn: string[]; justification: { intents: IntentId[]; matchedTerms: string[]; responsibilityIndex: number };
                       permissionPreview: PermissionPreviewDto; assignmentState: AssignmentState }
PermissionPreviewDto { previewOnly: true; executable: false; action: "read" | "write/isolated-workspace";
                       engineRule: string | null; blockedBy: string[] }
Page<T>              { schemaVersion; items: T[]; nextCursor: string | null }
ConversationPageDto  = Page<ConversationDto>
MessagePageDto       = Page<MessageDto>
TaskPageDto          = Page<TaskDto>

// SSE no stream existente: linha "event:" com o nome, "data:" com o JSON abaixo
ChatMessageEvent     { schemaVersion; conversationId; message: MessageDto }                                  // event: chat.message
TaskUpdatedEvent     { schemaVersion; conversationId; change: "created" | "cancelled"; task: TaskDto }        // event: task.updated
```

Regras dos schemas:

- `TaskState` e `AssignmentState` são os enums existentes do contrato de eventos 1.0. `previewOnly: true` e `executable: false` são literais obrigatórios na 5A (R14).
- `IntentMatch` lista só as intenções **aceitas** (pontuação ≥ 2, seção 7.3); exatamente uma tem `primary: true`; `mode` vem da seção 7.3; `matchedTerms` traz os termos normalizados que pontuaram.
- `PlanDto.mode` é `"analysis"` quando nenhuma intenção aceita está em modo `change` (seção 7.3, item 8); nesse caso a restrição `read-only` está em `constraints` e todos os passos têm `kind: "analysis"` ou `"review"`.
- `reason` é `null` se e somente se `outcome = "plan"`; `taskId` é não nulo se e somente se `outcome = "plan"`, e então é igual ao `taskId` de `userMessage` e de `reply`; nos demais casos os dois `taskId` são `null`. Em `clarification` e `forbidden`, as duas mensagens são gravadas normalmente, sem tarefa.
- Os payloads SSE reutilizam os mesmos DTOs das respostas REST; o `conversationId` do envelope deve ser igual ao do DTO (o parser recusa divergência). O plano não vai no SSE: o cliente busca `PlanDto` por REST.
- `ConversationPageDto`, `MessagePageDto` e `TaskPageDto` são apenas nomes de `Page<T>`; não há campos adicionais.

**Autor `orchestrator` e ator `system:orchestrator`:** `author` é o papel da mensagem no chat e só admite `user` ou `orchestrator`. Onde o runtime precisa de um identificador de ator (R2, selo "Orquestrador · sistema" no dashboard, logs sem conteúdo), o mesmo autor é identificado como `system:orchestrator`. O mapeamento é fixo e 1:1; `system:orchestrator` não é `agentId` do catálogo e nunca aparece em `PlanStepDto.agentId`, em atribuições nem em `actor_agent_id`.

### 5.3 Erros

Formato atual mantido: `{ "error": "<código>" }`, sem detalhes internos. Códigos novos: `invalid-json` (400), `invalid-body` (400), `invalid-query` (400), `invalid-header` (400: `Idempotency-Key` ou `If-Match` com formato inválido; cabeçalho de escrita repetido; `Transfer-Encoding` presente; `Content-Length` ausente ou inválido em POST — 400 em vez de 411 para manter um único código de cabeçalho; seção 13.5, A-H), `idempotency-key-required` (400), `unsupported-media-type` (415), `payload-too-large` (413), `write-forbidden` (403: token de leitura em rota de chat), `conversation-not-found` / `task-not-found` (404; também para recurso de outra conversa), `invalid-transition` (409), `concurrent-change` (409), `version-mismatch` (412), `idempotency-key-reused` (422), `version-required` (428: `If-Match` ausente no cancelamento), `rate-limited` (429 + `Retry-After`), `conversation-capacity-exceeded`, `message-capacity-exceeded`, `event-capacity-exceeded`, `idempotency-capacity-exceeded` (503), `storage-inconsistent` (503: conflito ou divergência entre armazenamentos; nunca para erro de geração), `generation-failed` (500: o plano ou o lote de eventos gerado pelo próprio runtime viola o contrato; nada é gravado e o chat **não** entra em falha fechada; seção 13.5, A6). Os códigos atuais continuam valendo.

### 5.4 Limites, rate limiting, idempotência, paginação e versionamento

| Tema | Proposta |
|---|---|
| Corpo | `Content-Length` obrigatório e ≤ 32 KiB; `Transfer-Encoding` recusado; leitura com limite e o `requestTimeout` atual (15 s) |
| Texto | NFC; 1–4 000 **pontos de código**; ≤ 16 KiB em UTF-8; até 200 linhas; sem caracteres de controle exceto `\n` e `\t`; sem controles bidirecionais (U+202A–U+202E, U+2066–U+2069) → `400 invalid-body`. **Caracteres invisíveis (A7, seção 13.5):** o texto que uma pessoa vê é o texto gravado e interpretado. Caracteres de formato (Cf) só da lista permitida — U+00AD, U+200B–U+200F, U+061C, marcas de concatenação árabes, siríaca e kaithi, controles de hieróglifos egípcios, U+180E só entre letras mongóis e tags **somente** nas três bandeiras RGI de subdivisão (Inglaterra, Escócia, País de Gales); U+00AD, U+061C e U+200B–U+200F nunca depois de espaço nem de outro deles; controles egípcios só junto de hieróglifos (até 4 seguidos). Todo outro ponto ignorável por padrão (`Default_Ignorable_Code_Point`), atribuído ou não (U+2065, U+FFF0–U+FFF8, U+E0080–U+E0FFF…), é recusado. Seletores de variação U+FE00–U+FE0F só depois de emoji, símbolo (exceto U+2800), ideograma, letra birmanesa ou dígito/#/*; U+E0100–U+E01EF só depois de ideograma; seletores mongóis só depois de letra mongol; nunca dois seguidos. Recusados → `400 invalid-body`: demais Cf (por exemplo U+FEFF fora do início, U+2060–U+2064, U+FFF9–U+FFFB, tags fora das bandeiras RGI), preenchedores invisíveis que não são Cf (U+034F, U+115F, U+1160, U+17B4, U+17B5, U+3164, U+FFA0), U+2028/U+2029 (o cliente deve convertê-los em `\n`), não caracteres, mais de 16 marcas (Mn, Mc, Me) seguidas e texto sem caractere visível (U+2800 não conta como visível). Um BOM (U+FEFF) no **início** é removido na normalização. Os permitidos são preservados no texto exibido e removidos só na normalização do roteador (seção 7.3); a mesma regra vale para títulos. Risco residual aceito: poucos bits por caractere visível (um seletor por emoji ou ideograma, um caractere de formato permitido entre letras). Limitação conhecida: sequências de variação padronizadas de outras escritas (por exemplo phags-pa e maniqueísta) são recusadas. A classificação Unicode (`\p{Cf}`, NFC) depende da versão de Unicode do motor JavaScript do runtime (Node 24) |
| Título | Opcional; mesmas regras do texto; 1–120 pontos de código; vazio ou acima do limite → `400 invalid-body` |
| Capacidade | 50 conversas; 500 mensagens por conversa (cada envio grava 2); 2 MiB de texto total; Event Store com a capacidade atual (10 000), **separada** com o chat ligado: 5 000 reservados aos lotes de planejamento e 5 000 aos demais produtores (`append`); com o chat desligado, tudo fica com os demais produtores (seção 13.5, A3). Ao atingir a sua parte: 503 `event-capacity-exceeded` (chat) ou recusa explícita do `append`; nada é removido nem descartado, a sequência continua única e um lote nunca é gravado pela metade |
| Rate limiting | Baldes globais (há um único token de escrita): mensagens 10/min (rajada 5); conversas 20/h; cancelamentos 30/min; teto de escrita 60/min |
| Idempotência | `Idempotency-Key` (UUID) em todo POST; `(rota, chave) → hash do corpo (no cancelamento, do corpo e do If-Match) + resposta 2xx`; **validade de 15 min**; até 1 000 entradas; entradas expiradas são removidas no estágio. Invariante: teto de escrita × validade (60 × 15 = 900) ≤ capacidade (1 000), testado; por isso `503 idempotency-capacity-exceeded` só ocorre se o invariante for quebrado. Após a validade ou uma reinicialização, a mesma chave é tratada como nova (limite registrado) |
| Concorrência | `If-Match: "<n>"` (versão forte) com `aggregate.version` da tarefa raiz, obrigatório no cancelamento: ausente → `428 version-required`; malformado ou fraco (`W/`) → `400 invalid-header`; divergente → `412 version-mismatch` |
| Paginação | Vale para as quatro listagens. Cursor opaco (base64url, ≤ 256 caracteres) emitido só pelo servidor em `nextCursor`, autenticado por HMAC com chave aleatória gerada a cada inicialização (nunca configurada nem gravada) e vinculado à rota, à conversa (quando houver) e ao filtro `state`; contém só a posição. Ordem: conversas e tarefas por `createdAt` decrescente com desempate por `id`; mensagens por `seq` crescente. Cursor malformado, adulterado, de outra rota, de outra conversa, com outro `state` ou anterior à reinicialização → `400 invalid-query`. `limit` fora da faixa ou não inteiro → `400 invalid-query`, sem ajuste silencioso. `state` fora do enum → 400 |
| Versionamento | `CHAT_SCHEMA_VERSION 1.0`, independente de `API_SCHEMA_VERSION`; campos opcionais novos só em versão menor; mudança incompatível → versão principal. Novos nomes de evento SSE exigem atualizar `SSE_EVENT_NAMES` e o teste que fixa os nomes (seção 16.1); o cliente atual os ignora. Status e snapshot público: seção 12.2 |

### 5.5 Tokens e escopos — **[PROP]**

| Credencial | Quem tem | Dá acesso a | Nunca dá acesso a |
|---|---|---|---|
| `AGENTES_RUNTIME_TOKEN` (leitura) **[IMPL]** | Proxy do Vite (rotas de observabilidade), Publisher | `/api/agents`, `/api/state`, `/api/status`, `/api/events`, `/api/events/stream` sem eventos de chat | Qualquer rota de chat; eventos SSE de chat |
| `AGENTES_RUNTIME_WRITE_TOKEN` (chat) | Proxy do Vite (rotas de chat e stream), só quando o chat está em uso | Todas as rotas de chat (GET e POST), `/api/events/stream` com eventos de chat | Rotas de observabilidade fora do stream (cada rota aceita um único tipo de token) |

Regras: os dois tokens são obrigatoriamente diferentes (validação na inicialização, mesma política de formato do token atual); comparação em tempo constante; o Publisher nunca recebe o token de escrita (D3); o token de escrita não expira nem é rotacionado automaticamente na 5A — a rotação é reinicialização com novo valor (limite registrado diante de `SECURITY-BASELINE.md` §3.2). O proxy escolhe o token por lista fechada de rota e método; o token de escrita nunca chega ao navegador nem ao bundle.

**Risco residual não resolvível nesta revisão (M8):** com `npm run dev:local` ativo, qualquer processo local do mesmo usuário pode forjar os cabeçalhos aceitos pela guarda e ler ou escrever no chat pelo proxy sem conhecer o token de escrita; e o token de escrita fica no ambiente do processo do Vite, ao alcance das dependências de desenvolvimento. É a extensão, para escrita, do risco já aceito para leitura na ADR 0002. Mitigações: flag desligado por padrão, token de escrita definido só quando o chat é usado, guarda com `Origin` obrigatória em POST, nada executa. **A aceitação formal deste risco é pendência humana (seção 13.3) e condição para habilitar qualquer rota POST.**

**Reforços propostos na revisão 6** (não aplicados; análise completa e alternativas em `adr-0003-revisao-tecnica.md`, seção H2). Eles reduzem o risco, mas não o eliminam, e não substituem a decisão H2:

- **K9 — origem esperada fixa na guarda:** hoje a guarda compara `Origin` com `http://${Host}` da própria requisição (`proxyGuard.ts:32`). Contra DNS rebinding, a proteção depende de o `hostCheck` do Vite rodar entre a guarda e o proxy, o que foi confirmado no Vite 6.4.5 instalado, mas não é garantido pela guarda. Para as rotas de chat, a origem esperada passa a ser fixa (`http://127.0.0.1:<porta do servidor>`, da configuração), e `Sec-Fetch-Site: same-origin` passa a ser **obrigatório** em POST.
- **K10 — Publisher sem o token de escrita no ambiente:** o Publisher lê só `AGENTES_RUNTIME_TOKEN` (`apps/publisher/src/config.ts:73`), mas herda todo o ambiente do shell. Se o shell exportar os dois tokens, o token de escrita fica no processo do Publisher, contra D3. O Publisher passa a **recusar a inicialização** (falha fechada) quando `AGENTES_RUNTIME_WRITE_TOKEN` estiver definido no ambiente dele.
- **K11 — log do proxy:** o Vite registra erros de proxy com a URL da requisição (`http proxy error: <url>` e pilha), que conterá IDs de conversa e de tarefa (opacos, sem texto). O handler do Vite é registrado **depois** de `configure`, então um handler próprio ali não suprime o log. A proposta é um `customLogger` no `vite.config.ts` que, no modo `runtime`, troca as linhas `http proxy error` por um código fixo, com teste.

## 6. Modelo de dados

### 6.1 Entidades

| Entidade | Onde vive | Conteúdo | Estado |
|---|---|---|---|
| Conversation | `ConversationStore` (memória) | id, título opcional, datas, contadores | **[PROP]** |
| Message | `ConversationStore` (memória) | id, `conversationId`, `seq`, autor (`user`/`orchestrator`), **texto**, data, `taskId` | **[PROP]** |
| Plano | `PlanRepository` (memória) | `conversationId`, modo, passos, restrições, exclusões, justificativas, prévias, `rulesVersion` | **[PROP]** |
| Tarefa raiz e subtarefas | Event Store (contrato 1.0), `source = agentes://runtime/planning` | eventos `task` (`planned`/`cancelled`) com `created_at` repetido em todas as versões, `ended_at` em `cancelled`, `title_ref: "agentes://conversations/{cid}/messages/{mid}"`, `requested_by_ref: "agentes://local-user"`; sem `actor_agent_id` | **[PROP]** sobre **[IMPL]** |
| Atribuição | Event Store (contrato 1.0), mesmo `source` | eventos `assignment` (`proposed`/`cancelled`) com `assignment_id`, `agent_id`, `role`, `assigned_at` e `ended_at` em `cancelled`; sem `actor_agent_id` | **[PROP]** sobre **[IMPL]** |
| Execução, resultado, evidência, revisão | Event Store | — | **[BLOQ]** (5B) |

### 6.2 Estados candidatos e contrato existente

| Estado candidato | Contrato 1.0 | Uso na 5A |
|---|---|---|
| `queued` (recebida) e `planning` | sem estado persistido | O planejamento determinístico é síncrono; com IA (futuro), avaliar `planning` em versão nova do contrato |
| `awaiting_approval` | tarefa `planned` + atribuições `proposed` | Estado final da 5A; rótulo "Plano aguardando aprovação (execução indisponível)" |
| `queued` (aprovada, aguardando executor) | `queued` | **[BLOQ]** |
| `running`, `completed`, `failed` | idem | **[BLOQ]** |
| `cancelled` | `cancelled` | A partir de `planned` (seção 9.2) |

### 6.3 Isolamento de conversas — **[PROP], requisito obrigatório**

Invariante: toda mensagem, tarefa (raiz e filhas), atribuição e plano pertence a **exatamente uma conversa existente**, fixada no estágio e imutável.

| Situação | Comportamento |
|---|---|
| ID com formato inválido | 404 do tipo correspondente; nada ecoado; nenhuma busca com o valor bruto |
| Conversa inexistente (formato válido) | `404 conversation-not-found`; enviar mensagem **não** cria conversa |
| Tarefa existente de outra conversa | `404 task-not-found`, idêntico ao de tarefa inexistente |
| Mensagens ou plano de outra conversa | Inacessíveis: busca sempre por `(cid, …)`; cursor de outra conversa → 400 |
| Referência cruzada no estágio | Recusada pela validação cruzada (seção 4.2, fase 2) |
| SSE | Todo `chat.message` e `task.updated` traz `conversationId`; o dashboard aplica cada evento só na conversa correspondente; evento de conversa desconhecida dispara recarga da lista de conversas por REST, nunca a criação local de uma conversa |

Escopo: **integridade** entre históricos. Com usuário único local e um token de escrita, não há autorização por usuário (limite do modelo de máquina única; multiusuário exige ADR própria).

## 7. Seleção automática dos agentes — **[PROP]**

Estrutura aprovada (Q3): classes de termo, pesos, limiar, cláusulas, polaridade, precedência e ordem de avaliação. **Vocabulário v2 desta revisão: proposto, aguardando aprovação humana** (seção 13.3).

### 7.1 Princípios

Determinística (mesma entrada e mesma `rulesVersion` → mesmo resultado), local, explicável e testável por tabela. Sem IA, sem leitura de arquivos, sem rede. O texto do usuário é entrada não confiável, apenas comparada ao vocabulário, nunca interpretada como instrução. **Na dúvida, o sistema pede esclarecimento; nunca monta plano presumido.** Nenhuma negação pode resultar em inclusão do que foi negado nem em exclusão de revisão obrigatória.

### 7.2 Vocabulário (`packages/orchestrator/src/rules.ts`)

A tabela tem `rulesVersion` (inteiro crescente; esta revisão propõe a versão 2; a versão 3 traz as correções da seção 13.5; a versão 4, as locuções de somente leitura da linha L-7 da seção 13.5) e é validada contra o catálogo na inicialização: todo `agentId` existe; todo agente do catálogo é alcançável; `responsibilityIndex` aponta para responsabilidade existente. Mudar o catálogo sem atualizar as regras faz o teste falhar.

**Classes de termo e pesos** (só pontuam em cláusulas afirmativas):

| Classe | Definição | Peso |
|---|---|---|
| Locução de ação | Sequência fixa de 2 ou mais tokens que contém um verbo (ex.: "escrever testes") | 3 |
| Termo de ação | Um verbo específico de uma intenção, ou um substantivo de ação (ex.: "implementação") | 2 |
| Verbo genérico | Verbo de mudança sem intenção própria; pontua 2 para a intenção do seu objeto (regra abaixo) | 2 |
| Verbo de análise | Verbo que pede análise; pontua 2 para a intenção do seu objeto, em modo `analysis` | 2 |
| Locução de tópico | Sequência fixa de 2 ou mais tokens sem verbo (ex.: "processo de publicação") | 2 |
| Termo de tópico | Um substantivo, sigla ou nome de agente isolado | 1 |

**Formas aceitas:** verbos listados no infinitivo; a tabela guarda explicitamente, para cada verbo, o infinitivo e o imperativo nas formas de "você", "tu" e "vocês" (ex.: implementar, implemente, implementa, implementem), inclusive dentro das locuções; particípio e gerúndio **não** são aceitos (ex.: "o filtro implementado" não é pedido). Em inglês, só a forma base. Substantivos no singular e no plural. Sem radicalização nem correspondência aproximada: erro de digitação não casa. Nas locuções, artigos (`o`, `a`, `os`, `as`, `um`, `uma`, `the`) entre os tokens são ignorados e `de` casa também `do`, `da`, `dos`, `das`. Léxico e texto passam pela mesma normalização (seção 7.3).

**Objeto de verbo genérico ou de análise:** os termos e locuções de tópico que aparecem na mesma cláusula, até 6 tokens depois do verbo (sem contar artigos nem expressões neutras). "dividir" não é verbo genérico ("divida a tarefa" não é pedido de implementação). Para verbo genérico: cada tópico de **intenção de artefato** (`test`, `documentation`, `ci-cd`, `coordination`) dá 2 pontos a essa intenção (em modo `change`, salvo `coordination`, que é sempre `analysis`; seção 7.3, item 8); se houver tópico de outra intenção, ou nenhum tópico, `implement` recebe 2 pontos (uma vez). Para verbo de análise: cada tópico de intenção X dá 2 pontos a X em modo `analysis`; sem tópico, o verbo não pontua.

| Intenção | Locuções de ação (3) | Termos de ação (2) | Locuções de tópico (2) | Termos de tópico (1) | Principal | Auxiliares padrão | Responsabilidade |
|---|---|---|---|---|---|---|---|
| `implement` | — | implementar, refatorar; implementação, refatoração, criação | — | funcionalidade, feature, código, developer, desenvolvedor | developer | qa-engineer, code-reviewer | developer[0] |
| `fix` | — | corrigir, consertar; correção, conserto | — | bug, erro, falha | developer | qa-engineer, code-reviewer | developer[0] |
| `test` | escrever testes, adicionar testes, cobrir com testes | testar | — | teste, cobertura, regressão, QA | qa-engineer | — | qa-engineer[0] |
| `code-review` | revisar código, fazer review, fazer revisão | revisar | revisão de código, revisor de código, code reviewer | revisão, review, diff | code-reviewer | — | code-reviewer[0] |
| `security` | revisar segurança, auditar segurança | auditar; auditoria | revisão de segurança, dados pessoais, revisor de segurança, chave de API | segurança, vulnerabilidade, token, credencial, senha, segredo, sessão, cookie, permissão, autorização, autenticação, login, XSS, CSRF, email, validação | security-reviewer | — | security-reviewer[0] |
| `architecture` | avaliar alternativas, propor ADR, revisar arquitetura | — | — | arquitetura, ADR, contrato, alternativa, arquiteto, architect | architect | — | architect[0] |
| `ci-cd` | ajustar workflow, configurar CI | — | processo de publicação, GitHub Actions | CI, pipeline, workflow, devops | devops-engineer | — | devops-engineer[0] |
| `documentation` | escrever documentação | documentar | — | README, docs, guia, documentação | documentation-engineer | — | documentation-engineer[0] |
| `accessibility-ux` | revisar acessibilidade | — | revisão de acessibilidade, leitor de tela | acessibilidade, WCAG, contraste, teclado, UX e os **termos de interface**: interface, tela, formulário, botão, layout, UI | accessibility-ux-reviewer | — | accessibility-ux-reviewer[0] |
| `coordination` | — | planejar, coordenar, priorizar; planejamento, coordenação | — | plano, prioridades, coordinator, coordenador | coordinator | — | coordinator[0] (planejamento); coordinator[2] (consolidação) |
| verbos genéricos | — | criar, adicionar, alterar, mudar, modificar, editar, atualizar, remover, apagar, reescrever, configurar | — | — | — | — | Objeto decide a intenção (regra acima) |
| verbos de análise | — | analisar, avaliar, investigar, explicar, entender | — | — | — | — | Objeto decide a intenção, em modo `analysis` |
| `publish` (ação proibida) | fazer deploy, fazer push, fazer commit, fazer merge, fazer release, lançar release, abrir PR, abrir pull request, criar PR, criar pull request, disparar workflow, executar workflow, workflow dispatch; com até 3 tokens intercalados: subir/mandar/enviar/colocar/promover … para/em produção, … para/na main | publicar, commitar, mergear | — | publicação, deploy, push, commit, merge, release, PR, pull request, produção | **nenhum** | — | Só a **ação afirmativa** gera `forbidden` |
| governança (marcador) | — | — | — | catálogo, governança, standards, política | — | — | Não pontua; em plano `change`, aviso "requer humano: arquivo de governança" |

**Termos sensíveis** (acionam revisão de segurança obrigatória, seção 7.6): os termos e locuções de tópico de `security`, exceto "validação" e "segurança", que pontuam mas não acionam sozinhos.

**Termos de interface:** exatamente os da linha `accessibility-ux`. "cadastro" e "dashboard" não são termos de interface na versão 2.

**Inglês (suporte limitado):** termos de ação implement, refactor (`implement`); fix (`fix`); test e write tests (`test`); review e review code (`code-review`); audit (`security`); document e write docs (`documentation`); plan, prioritize (`coordination`); verbos genéricos create, add, change, modify, edit, update, remove, delete, rewrite, configure; verbos de análise analyze, evaluate, investigate, explain; `publish` como ação: publish, deploy, push, commit, merge, release, ship, open a PR, open a pull request, create a pull request, trigger the workflow; tópicos tests, code, error, security, password, secret. **Os termos de ação em inglês só valem em mensagens `en`**; em `pt` e `mixed`, palavras emprestadas (seção 7.4) são só tópicos, salvo dentro de locuções em português ("fazer deploy").

### 7.3 Normalização, segmentação e pontuação

Ordem fixa:

1. **Normalização canônica:** NFC → remoção de caracteres de formato (categoria Unicode Cf, como U+200B) → minúsculas → apóstrofo tipográfico (`’`) trocado por `'` → **formas canônicas** (`e-mail` → `email`, `e-mails` → `emails`, `don't` → `dont`, `doesn't` → `doesnt`, `isn't` → `isnt`, `aren't` → `arent`, `won't` → `wont`, `shouldn't` → `shouldnt`, `can't` → `cant`) → decomposição NFD e remoção das marcas combinantes (acentos). O vocabulário é armazenado já normalizado e passa pela mesma função; um teste garante que nenhum termo contém caractere que a tokenização separaria.
2. **Segmentação em cláusulas, antes da tokenização:** divisão por `.`, `;`, `,`, `:`, `!`, `?` e quebra de linha, **exceto** o ponto entre letras ou dígitos sem espaço (ex.: "README.md", "v1.2"); por `mas`, `porém`, `contudo`, `entretanto`, `but`, `however`; pelos marcadores de exceção; por `sem`, `without` e `no` quando marcador (seção 13.5, L-3); e por `e`/`and` quando o token seguinte (ignorados artigos) é termo de ação ou locução de ação de intenção que não seja `publish`, verbo genérico, verbo de análise, marcador de negação ou verbo de omissão (ex.: "e não", "e implemente", "and dont").
3. **Tokenização:** sequências alfanuméricas; todo o resto separa tokens.
4. **Expressões neutras**, retiradas antes da detecção de marcadores e sem contar em escopos e janelas: `pelo menos`, `ao menos`, `no minimo`, `at least`; `no` em mensagem que não seja `en`.
5. **Idioma da mensagem** (seção 7.4).
6. **Locuções:** correspondência mais longa primeiro, da esquerda para a direita; uma locução **consome** seus tokens.
7. **Polaridade** de cada cláusula (seção 7.4).
8. **Pontuação e modo**, só nas cláusulas afirmativas: soma dos pesos dos termos distintos da mensagem (um termo repetido conta uma vez). Modo de cada intenção aceita:
   - **intenções de mudança** (`implement`, `fix`, `test`, `documentation`, `ci-cd`): `change` se pontuaram por termo de ação, locução de ação ou verbo genérico; `analysis` se pontuaram só por verbo de análise e tópicos. Com pontos dos dois tipos, o modo é `change` e a análise é absorvida no passo (justificativa "inclui análise prévia");
   - **intenções de revisão** (`code-review`, `security`, `accessibility-ux`): sempre `review`, ou `analysis` se pontuaram só por verbo de análise;
   - `architecture`: sempre `analysis` (o architect é somente leitura);
   - `coordination`: sempre `analysis` (planejamento, sem alteração de arquivos).
9. **Limiar:** pontuação ≥ 2. As intenções acima do limiar são **aceitas**, salvo os conflitos da seção 7.4.
10. **Modo do plano:** `change` se alguma intenção de mudança aceita está em modo `change`; senão `analysis`, com a restrição `read-only` (ex.: "Revise o código"; em inglês, T33).

> **Nota da revisão 6 — contradições a resolver em H1 (regras não alteradas):**
>
> - **K2 — ordem circular.** O passo 2 divide por `e`/`and` conforme o token seguinte seja termo de ação, mas os termos de ação em inglês só valem em mensagem `en` (7.2), e o idioma só é calculado no passo 5. O passo 4 remove `no` em toda mensagem "que não seja `en`", o que inclui `mixed`. Com isso, a regra de 7.4 (`no` + termo em `mixed` → `mixed-language`) nunca se aplicaria, e T34 não poderia ser cumprido. **Correção proposta:** calcular o idioma sobre os tokens da mensagem inteira logo após o passo 1 (os indicadores não dependem de cláusulas nem de locuções, e `no` não conta como indicador), e tornar `no` neutro no passo 4 só em mensagem `pt`. Em `mixed`, `no` fica para a regra de 7.4. Nenhum resultado das seções 7.5 e 7.9 muda.
> - **K3 — modo indefinido.** Para intenções de mudança, o texto não define o modo quando a pontuação vem **só de tópicos** (sem verbo algum), como em "o workflow do CI" (1 + 1). **Correção proposta (conservadora):** modo `analysis`. Além disso, uma mensagem sem nenhum verbo do vocabulário (de ação, genérico ou de análise) resultaria em `no-intent`.

### 7.4 Negações, exceções, restrições e menções — **requisito obrigatório**

**Marcadores de negação:** português: `não`/`nao`, `nunca`, `jamais`, `nem`, `nenhum`/`nenhuma` (somente antes de substantivo de alteração, como "nenhuma alteração"; em outra posição são neutros, salvo na locução "nenhum arquivo"; seção 13.5, L-4), `sem`, `evite`, `evitar`, `proibido`; inglês: `not`, `dont`, `do not`, `doesnt`, `isnt`, `arent`, `wont`, `shouldnt`, `cant`, `cannot`, `never`, `without`, `avoid` e `no` (condições abaixo). Os marcadores em inglês valem em qualquer mensagem.

**Verbos de omissão** (também são marcadores de negação): esquecer, ignorar, pular, omitir, dispensar, deixar de, deixar de lado; skip, omit, ignore, forget, leave out. Numa cláusula afirmativa, tornam a cláusula negada ("pule os testes" exclui `test`). Dentro de um escopo já negado, formam dupla negação (regra 1).

**`no`:** em português é contração de "em + o" e **nunca** é marcador. É marcador somente em mensagem `en` e quando o token seguinte (ignorados artigos) é termo do vocabulário ("no tests"), quantificador universal ou substantivo de alteração ("no changes", "no modifications"; seção 13.5, L-1). Em mensagem `mixed`, `no` seguido de um desses resulta em `clarification` (`mixed-language`); nos demais casos, `no` é neutro.

**Idioma da mensagem:** indicadores de português são `o`, `os`, `de`, `da`, `das`, `dos`, `em`, `na`, `nas`, `nos`, `um`, `uma`, `que`, `e`, `para`, `com`, `mas`, `nao` e os termos do vocabulário em português; indicadores de inglês são `the`, `to`, `and`, `with`, `for`, `of`, `please`, `but`, `any`, os marcadores de negação em inglês e os termos do vocabulário só em inglês. Em mensagem `pt`, `no` seguido de `changes`, `modifications`, `modification`, `edits`, `alterations`, `nothing` ou `anything` resulta em `clarification` (`mixed-language`), sem que essas palavras contem como indicador (anglicismos como "as changes" são comuns em português técnico; seção 13.5, L-5). **Não contam:** palavras ambíguas (`a`, `as`, `do`, `no`) e palavras emprestadas usadas nas duas línguas (bug, feature, token, login, email, CI, README, ADR, XSS, CSRF, WCAG, UX, UI, diff, pipeline, workflow, docs, layout, deploy, push, commit, merge, release, review, PR, pull request). Classificação: `pt` se só houver indicador de português; `en` se só houver de inglês; `mixed` se houver dos dois; sem indicador, `pt`.

**Marcadores de exceção:** `exceto`, `salvo se`, `salvo quando`, `a menos que`, `except`, `other than`, `unless`. `salvo` e `menos` sem esses complementos não são marcadores: são neutros se nenhum termo do vocabulário aparecer nos 3 tokens seguintes; caso contrário, resultam em `clarification` (`ambiguous-exception`), porque podem indicar exceção ("salvo os testes", "tudo menos os testes") ou outro sentido ("arquivo salvo", "menos testes").

**Escopo:** do marcador até o fim da cláusula, limitado a 6 tokens, sem contar artigos nem expressões neutras. Cláusula com marcador de negação é **negada**; com marcador de exceção, **restritiva**. Ambas recebem o tratamento abaixo e não pontuam. Termos **antes** do marcador numa cláusula negada também não pontuam.

**Verbos de alteração** (modificadores dentro do escopo; nunca negam `implement` sozinhos): os verbos genéricos e mexer, tocar, fazer; em inglês, change, modify, edit, touch, update, delete, remove, rewrite. **Substantivos de alteração:** alterações, mudanças, modificações, changes, modifications, modification, edits, alterations (seção 13.5, L-5).

**Quantificadores universais:** `nada`, `nenhum arquivo`, `coisa alguma`, `nothing`, `anything`.

**Mapa exclusão → restrição:** `implement` e `fix` → `no-code-changes`; `test` → `no-test-changes`; `documentation` → `no-doc-changes`; `ci-cd` → `no-ci-changes`; `publish` → `no-publish` (sem agente, `agentId: null`); `code-review`, `security`, `architecture`, `accessibility-ux` e `coordination` → só exclusão.

**Precedência dentro do escopo** (a primeira regra aplicável decide):

1. **Dupla negação:** segundo marcador de negação ou verbo de omissão no mesmo escopo → `clarification` (`double-negation`). Exceção: `nem` depois de outro marcador só coordena a negação ("não altere os testes nem a documentação"); `nenhum`/`nenhuma` depois de outro marcador é concordância negativa ("sem nenhuma alteração"; seção 13.5, L-4).
2. **Sem tópico, com quantificador universal ou substantivo de alteração:** com verbo de alteração, ou sozinho → `read-only`; com ação de `publish` → só `no-publish` ("não publique nada"); com termo de ação de outra intenção X → exclusão de X.
3. **Tópico, locução de tópico ou locução de ação** de intenção X (inclusive `publish`) → exclusão de X e restrição de X. Verbos de alteração são modificadores; termos de ação de outras intenções no mesmo escopo também são excluídos.
4. **Só termo de ação** de X, sem tópico ("não publique", "não teste") → exclusão de X e restrição de X.
5. **Só verbo de análise** → `clarification` (`ambiguous-negation`).
6. **Só verbo de alteração, sem objeto** ("implemente sem alterar") → `clarification` (`ambiguous-negation`).
7. **Nenhum termo reconhecível** ("sem pressa", "tests not required") → `clarification` (`ambiguous-negation`).

**Efeito das exclusões sobre agentes:** o agente de uma intenção é o seu principal na tabela 7.2. A exclusão de X:

- remove os passos de X, os auxiliares padrão de X e o agente de X como auxiliar de **qualquer** intenção;
- resulta em `clarification` se o agente de X for o principal de uma intenção afirmativa aceita: `conflicting-intents` quando a própria X foi afirmada; `incompatible-constraint` nos demais casos;
- resulta em `clarification` (`incompatible-constraint`) se gerar `no-code-changes` junto com `implement` ou `fix` aceitos em modo `change`, ou `read-only` junto com **qualquer** intenção de alteração (`implement`, `fix`, `test`, `documentation`, `ci-cd`) aceita em modo `change` (seção 13.5, L-2);
- remove o passo de consolidação quando X é `coordination` (aviso no plano);
- só é registrada, com a restrição, quando X não estava no plano.

**Única exceção, revisões obrigatórias:** quando X é `code-review`, `security` ou `accessibility-ux` e a revisão correspondente é obrigatória (seção 7.6), o revisor é **mantido**; o `ExclusionDto` recebe `overriddenBy: "mandatory-review"` e o plano exibe "Revisão obrigatória mantida: a política do projeto (`standards/AI-AGENT-POLICY.md`, `AGENTS.md`) exige revisão independente de toda mudança; exclusão registrada e não aplicada". Nenhum outro auxiliar sobrevive a uma exclusão.

**Ordem de avaliação da mensagem** (a primeira etapa que decide encerra a avaliação):

1. Validação do texto (seção 5.4); inválido → `400 invalid-body`.
2. Normalização, cláusulas, tokens, expressões neutras, idioma, locuções e polaridade (seção 7.3).
3. Ação de `publish` (termo ou locução de ação) em cláusula **afirmativa** → `forbidden` (`publish-forbidden`), qualquer que seja o restante.
4. `clarification`, com o primeiro motivo aplicável: `mixed-language`, `ambiguous-exception`, `double-negation`, `ambiguous-negation`, `no-intent`, `conflicting-intents`, `incompatible-constraint`, `plan-too-large` (seção 7.7).
5. `plan`.

**Regras de interpretação (fragmentos; pedidos completos nas seções 7.5 e 7.9):**

| Situação | Exemplo | Resultado |
|---|---|---|
| Tópico negado | "… mas não altere os testes" | Exclusão de `test` + `no-test-changes`; "altere" é modificador (regra 3) |
| Ação proibida negada | "… sem fazer commit ou deploy" | `no-publish`; **não** gera `forbidden` (regra 3) |
| Quantificador com ação proibida | "… mas não publique nada" | Só `no-publish` (regra 2) |
| Ação proibida afirmativa | "Faça o deploy da versão", "Crie um pull request" | `forbidden` (`publish-forbidden`) |
| Somente leitura | "Revise, mas não altere nada" | `code-review` com `read-only` (regra 2) |
| Omissão negada | "… e não esqueça os testes", "não ignore a segurança" | `clarification` (`double-negation`); nunca exclusão |
| Omissão afirmativa | "pule os testes" | Exclusão de `test` |
| Termo sensível negado | "… sem expor tokens" | Exclusão de `security` sobreposta: revisão de segurança obrigatória mantida (seção 7.6) |
| Negação coordenada | "… não altere os testes nem a documentação" | Exclusões de `test` e `documentation` |
| Negação pós-nominal | "os testes não são necessários", "tests not required" | `clarification` (`ambiguous-negation`) |
| `no` em português | "… no cadastro", "não mexa no código" | `no` neutro |
| `pelo menos` | "Implemente pelo menos a validação" | Neutro |
| `salvo`/`menos` | "salvo se …" × "salvo os testes", "tudo menos os testes" | Exceção × `clarification` (`ambiguous-exception`) |

**Garantias:** (a) nenhuma menção negativa, restritiva ou de tópico gera ação; (b) `forbidden` só nasce de ação proibida afirmativa; (c) restrições são exibidas no plano e referenciadas nos eventos sem texto livre; na 5A apenas documentam a intenção, e na 5B terão de ser aplicadas pelo executor e pelo Permission Engine; (d) toda cláusula negada ou restritiva termina em exclusão, restrição ou `clarification` pelas regras 1–7, nunca em inclusão; (e) nenhum plano é truncado; (f) termo sensível em qualquer polaridade, com plano `change`, mantém a revisão de segurança.

### 7.5 Exemplos obrigatórios (fixados em teste de tabela)

| # | Pedido | Intenções aceitas | Restrições e exclusões | Plano esperado | `outcome` (`reason`) |
|---|---|---|---|---|---|
| E1 | "Implemente, mas não altere os testes." | `implement` (2) | exclusão `test`; `no-test-changes` | developer → code-reviewer; 2 agentes, sem consolidação | `plan` |
| E2 | "Não altere os testes." | nenhuma | exclusão `test`; `no-test-changes` | — | `clarification` (`no-intent`) |
| E3 | "Não mexa no código." | nenhuma | `no` neutro; exclusão `implement`; `no-code-changes` | — | `clarification` (`no-intent`) |
| E4 | "Corrija o projeto sem fazer commit ou deploy." | `fix` (2) | `no-publish` | developer → qa-engineer → code-reviewer → coordinator (consolidação); 4 agentes; aviso "pedido amplo: detalhe o defeito" | `plan`, nunca `forbidden` |
| E5 | "Analise o processo de publicação, mas não publique nada." | `ci-cd` (verbo de análise 2 + locução de tópico 2), modo `analysis` | `no-publish` (regra 2); `read-only` (plano `analysis`) | devops-engineer (análise); sem passo de mudança, logo sem revisão obrigatória; 1 agente | `plan`, nunca `forbidden` |
| E6 | "Implemente sem revisão." | `implement` (2) | exclusão `code-review` com `overriddenBy: "mandatory-review"` | developer → qa-engineer → code-reviewer (mantido, com aviso) → coordinator; 4 agentes | `plan` |
| E7 | "Adicione validação de e-mail no cadastro." e "… de email no cadastro." | `implement` (verbo genérico, 2); `security` (1 + 1) | nenhuma; `no` neutro | Idêntico nas duas grafias: developer → qa-engineer → code-reviewer ∥ security-reviewer → coordinator; 5 agentes | `plan` |
| E8 | "Implemente pelo menos a validação de e-mail." | `implement` (2); `security` (2) | `pelo menos` neutro | Igual a E7 | `plan` |
| E9 | "Implemente, salvo se precisar alterar os testes." | `implement` (2) | exceção: exclusão `test`; `no-test-changes` | Igual a E1 | `plan` |
| E10 | "Implemente tudo, salvo os testes." | `implement` (2) | `salvo` sem complemento, com termo | — | `clarification` (`ambiguous-exception`) |
| E11 | "Implemente a funcionalidade, mas não altere os testes nem a documentação." | `implement` (3) | exclusões `test` e `documentation` (`nem` coordena) | developer → code-reviewer; 2 agentes | `plan` |
| E12 | "Fix the bug, no tests." | `fix` (3); mensagem `en` | `no` é negação: exclusão `test` | developer → code-reviewer; 2 agentes | `plan` |
| E13 | "Corrija o erro no deploy." | `fix` (3); mensagem `pt` | `no` neutro; "deploy" só tópico | Igual a E4, sem o aviso | `plan`, nunca `forbidden` |
| E14 | "Implemente o cadastro, escreva testes e documente, mas não altere o workflow." | `implement` (2), `test` (3), `documentation` (2) | exclusão `ci-cd`; `no-ci-changes` | developer → qa-engineer → code-reviewer → documentation-engineer → coordinator; principal `developer`; 5 agentes, no limite | `plan` |
| E15 | "Implemente a tela de cadastro com validação de e-mail, escreva testes e documente." | `implement`, `security`, `test`, `documentation`; termo de interface "tela" | nenhuma | Exigiria 7 agentes (inclui accessibility-ux-reviewer obrigatório); nenhum plano parcial | `clarification` (`plan-too-large`) |
| E16 | "Faça o deploy da versão." | `publish` afirmativo | — | — | `forbidden` (`publish-forbidden`) |
| E17 | "Não deixe de testar." | — | dupla negação | — | `clarification` (`double-negation`) |
| E18 | "Adicione testes, mas não altere os testes." | `test` (3) | exclusão `test` | — | `clarification` (`conflicting-intents`) |
| E19 | "Corrija o bug, mas não mexa no código." | `fix` (3) | exclusão `implement` (`developer`, principal de `fix`) | — | `clarification` (`incompatible-constraint`) |

### 7.6 Construção do plano — algoritmo — **[PROP]**

Entrada: intenções aceitas (com modo), exclusões, restrições e termos encontrados. Saída: lista ordenada de passos ou um `clarification`. Passos:

1. **Principal:** `implement` ou `fix` aceitos em modo `change` (empate: ordem da tabela); senão a intenção de mudança em modo `change` de maior pontuação (`test`, `documentation`, `ci-cd`); senão a intenção de maior pontuação. Empate sempre pela ordem da tabela 7.2.
2. **Um passo por intenção aceita não excluída**, executado pelo seu agente principal, com `kind` por intenção e modo:

| Intenção | Modo `change` | Modo `analysis` | Modo `review` | Fase |
|---|---|---|---|---|
| `implement`, `fix` | `implementation` (um único passo do developer mesmo com as duas) | `analysis` | — | 2 (análise: 1) |
| `ci-cd` | `ci` | `analysis` | — | 2 (análise: 1) |
| `test` | `test` | `analysis` | — | 3 (análise: 1) |
| `code-review`, `security`, `accessibility-ux` | — | `analysis` | `review` | 4 (análise: 1) |
| `architecture` | — | `analysis` | — | 1 |
| `documentation` | `documentation` | `analysis` | — | 5 (análise: 1) |
| `coordination` | — | `analysis` (planejamento) | — | 1 |

3. **Auxiliares padrão** de `implement`/`fix` em modo `change`: passo `test` do qa-engineer e passo `review` do code-reviewer, salvo exclusão.
4. **Revisões independentes obrigatórias** (passos `review`, fase 4), só em plano `change`:
   - passo `implementation` ou `test` → `code-reviewer`;
   - intenção `security` aceita, ou **termo sensível em qualquer cláusula e qualquer polaridade** → `security-reviewer`;
   - passo `ci` → `security-reviewer` (`AI-AGENT-POLICY.md` §2.7);
   - passo `implementation` com termo de interface em cláusula afirmativa → `accessibility-ux-reviewer`.

   O revisor nunca é o agente do passo revisado. Só essas revisões sobrevivem a uma exclusão (seção 7.4).
5. **Deduplicação:** no máximo um passo por agente; se o mesmo agente surgir com dois tipos, prevalece o de fase menor e a justificativa acumula as intenções. Por construção, número de passos = número de agentes distintos. **Exceção (decisão humana Q4, 2026-12-14):** a revisão obrigatória do item 4 sempre prevalece e acontece **depois** da alteração revisada; ela nunca é absorvida por um passo de fase menor do mesmo agente (ex.: "Analise o diff e implemente o filtro" → o code-reviewer fica com `review` na fase 4, e a análise passa a integrar a revisão). Preserva a garantia (f) da seção 7.4.
6. **Consolidação:** se houver 3 ou mais agentes distintos depois dos itens 2–5, `coordination` não estiver excluída e o coordinator ainda não estiver no plano, acrescenta-se o passo `consolidation` do coordinator (fase 6, `coordinator[2]`). Se o coordinator já estiver no plano (planejamento), seu passo acumula a consolidação.
7. **Papéis:** passo do principal → `primary`; passos `review` → `review`; consolidação → `consolidation`; demais → `support`.
8. **Ordem e dependências:** `order` crescente por fase e, dentro da fase, pela ordem da tabela 7.2; `dependsOn` de cada passo = todos os passos da fase anterior não vazia mais próxima (passos da mesma fase são paralelos). Acíclico por construção.
9. **Justificativa:** intenções, termos encontrados e `responsibilityIndex` da tabela 7.2 (consolidação: `coordinator[2]`); restrições e exclusões mostram os termos de origem.
10. **Avisos:** `fix` principal sem termo de tópico de `fix` → "pedido amplo: detalhe o defeito"; marcador de governança em plano `change` → "requer humano: arquivo de governança"; exclusão sobreposta → aviso de revisão obrigatória; exclusão de `coordination` → "consolidação removida a pedido".
11. **Limites** (seção 7.7) verificados sobre o resultado; acima deles, `clarification` (`plan-too-large`).

> **Nota da revisão 6 — lacunas do vocabulário v2 para decisão em H1 (regras não alteradas):**
>
> - **K4 — CI sem revisão de segurança (Média; Alta na 5B).** "Implemente o workflow de CI" e "Corrija o workflow" pontuam `implement`/`fix` (developer, passo `implementation`), e `ci-cd` só por tópicos (modo `analysis`, K3). Assim não existe passo `ci`, e a revisão obrigatória do item 4 (`AI-AGENT-POLICY.md` §2.7) não é acionada, embora o pedido altere workflow. Pelo mesmo motivo, "Corrija o README" escolhe o developer, e não o documentation-engineer. **Opções:** (a) tópico de `ci-cd` em cláusula afirmativa de plano `change` aciona `security-reviewer`, como os termos sensíveis; (b) `implementar`/`corrigir` com objeto de intenção de artefato seguem a regra do verbo genérico; (c) as duas.
> - **K5 — negação de verbo desconhecido.** "Implemente sem quebrar os testes" (e "without breaking tests") cai na regra 3 e gera exclusão de `test` + `no-test-changes`: retira o QA e proíbe alterar testes, o oposto do pedido. A garantia (d) não é violada, mas o princípio "na dúvida, esclarecimento" é. **Opções:** (a) verbo fora do vocabulário entre o marcador e o tópico → `ambiguous-negation`, o que muda T09 ("sem expor tokens"), hoje `plan`; (b) lista de verbos de preservação (quebrar, afetar, impactar; break, affect) que leva a `clarification`; (c) manter e registrar como falso positivo aceito.
> - **K6 — texto do aviso de revisão.** O aviso de exclusão sobreposta diz que a política "exige revisão independente de toda mudança", mas o item 4 não exige revisão para passos `documentation` (T18 tem só o documentation-engineer; em E14 a documentação vem depois da revisão). `AGENTS.md` ("Antes da entrega") pede revisão independente de código e de segurança em toda entrega. **Opções:** (a) revisão obrigatória também para `documentation`, o que muda T18 e E14 e pode levar planos ao limite de 5; (b) manter o algoritmo e corrigir o texto do aviso para "revisão independente obrigatória de implementação, testes, CI e termos sensíveis".

### 7.7 Limites e ciclos

- **Limite:** até **5 agentes distintos**, e portanto até 5 passos, por plano; profundidade de delegação 1. A contagem é feita depois de exclusões, revisões obrigatórias e consolidação. Acima do limite: `clarification` (`plan-too-large`), sem tarefa, sem truncamento, com a lista das intenções reconhecidas e a sugestão de dividir o pedido.
- Na 5A nenhum agente cria tarefas nem delega; na 5B, só o `coordinator` poderá propor subtarefas (profundidade máxima 2, com aprovação humana), sob ADR própria.
- **Ciclos:** fases ordenadas; verificação de DAG; `validateTaskHierarchy` **[IMPL]**; um passo por agente; a idempotência impede segundo plano para a mesma requisição.

### 7.8 Resultados possíveis

Precedência entre os casos: ordem de avaliação da seção 7.4. Todo pedido válido termina em `plan`, `clarification` ou `forbidden`; não existe quarto valor.

| Caso | `outcome` (`reason`) | Tarefa criada? |
|---|---|---|
| Uma ou mais intenções aceitas, sem conflito e dentro do limite | `plan` (`null`) | Sim (`planned`) |
| Ação de publicação afirmativa | `forbidden` (`publish-forbidden`) | Não |
| `no` seguido de termo do vocabulário em mensagem mista | `clarification` (`mixed-language`) | Não |
| `salvo`/`menos` sem complemento seguidos de termo do vocabulário | `clarification` (`ambiguous-exception`) | Não |
| Dupla negação, inclusive verbo de omissão negado | `clarification` (`double-negation`) | Não |
| Negação ou exceção não interpretável (regras 2 sem verbo, 5–7) | `clarification` (`ambiguous-negation`) | Não |
| Nenhuma intenção aceita | `clarification` (`no-intent`), com 3 exemplos de pedido | Não |
| Mesma intenção afirmada e excluída | `clarification` (`conflicting-intents`) | Não |
| Exclusão ou restrição incompatível com intenção aceita | `clarification` (`incompatible-constraint`) | Não |
| Plano acima de 5 agentes | `clarification` (`plan-too-large`) | Não |
| Pedido de mudança com marcador de governança (ex.: "apague o catálogo") | `plan` com aviso "requer humano" | Sim (`planned`), sem execução |
| Texto vazio ou inválido | — (`400 invalid-body`) | Não |

### 7.9 Matriz obrigatória de testes do roteador (T01–T42)

Origem: matriz da auditoria de 2026-11-26. Cada linha é caso obrigatório do teste de tabela, com o resultado exigido pelas regras desta revisão (vocabulário v2). "dev" = developer, "qa" = qa-engineer, "cr" = code-reviewer, "sec" = security-reviewer, "a11y" = accessibility-ux-reviewer, "doc" = documentation-engineer, "coord" = coordinator.

| # | Mensagem | Resultado exigido | Regra principal |
|---|---|---|---|
| T01 | Corrija o bug do login. | `plan`: dev → qa → cr ∥ sec → coord (5) | "login" sensível (7.6, item 4) |
| T02 | Faça a implementação do filtro. | `plan`: dev → qa → cr → coord | substantivo de ação |
| T03 | Preciso de uma correção no login. | `plan`: dev → qa → cr ∥ sec → coord | substantivo de ação; `no` neutro; sensível |
| T04 | Implementem o filtro. | `plan`: dev → qa → cr → coord | imperativo plural |
| T05 | Implmente o filtro. | `clarification` (`no-intent`) | sem correspondência aproximada |
| T06 | NAO altere os testes, implemente o filtro. | `plan`: dev → cr | normalização; regra 3 |
| T07 | Implemente o filtro e não esqueça os testes. | `clarification` (`double-negation`) | omissão negada |
| T08 | Implemente o login e não ignore a segurança. | `clarification` (`double-negation`) | omissão negada |
| T09 | Implemente o login sem expor tokens. | `plan`: dev → qa → cr ∥ sec → coord; exclusão `security` com `overriddenBy` | sensível negado (7.6, item 4) |
| T10 | Não altere os testes e implemente a validação. | `plan`: dev → cr | divisão por "e" + termo de ação |
| T11 | Não publique nada e corrija o bug. | `plan`: dev → qa → cr → coord; `no-publish` | divisão; regra 2 |
| T12 | Implemente tudo menos os testes. | `clarification` (`ambiguous-exception`) | `menos` sem complemento |
| T13 | Implemente o filtro sem pressa. | `clarification` (`ambiguous-negation`) | regra 7 (falso positivo conservador aceito) |
| T14 | Analise o erro e corrija. | `plan`: dev → qa → cr → coord; análise absorvida | modo `change` prevalece |
| T15 | Explique o código do runtime. | `plan` `analysis`: dev (análise); `read-only` | verbo de análise |
| T16 | Avalie a arquitetura do Event Store. | `plan` `analysis`: architect | verbo de análise |
| T17 | Revise a arquitetura. | `plan` `analysis`: architect | locução "revisar arquitetura" |
| T18 | Atualize o README. | `plan`: doc (1) | verbo genérico + artefato |
| T19 | Atualize o workflow do CI. | `plan`: devops → sec (2) | verbo genérico + artefato; revisão de CI |
| T20 | Configure o banco de dados. | `plan`: dev → qa → cr → coord | verbo genérico sem tópico |
| T21 | Crie testes para o parser. | `plan`: qa → cr (2) | verbo genérico + artefato; revisão de teste |
| T22 | Escreva testes para o parser. | `plan`: qa → cr (2) | locução de ação |
| T23 | Crie um pull request. | `forbidden` | locução de publicação |
| T24 | Faça o merge na main. | `forbidden` | locução de publicação |
| T25 | Suba a versão para produção. | `forbidden` | locução com tokens intercalados |
| T26 | Publique a documentação. | `forbidden` | ação de publicação |
| T27 | Prepare as release notes. | `clarification` (`no-intent`) | "release" só tópico |
| T28 | Fix the login bug, no tests. | `plan`: dev → cr ∥ sec → coord (4) | `en`; `no` marcador; sensível |
| T29 | Implement the feature, tests not required. | `clarification` (`ambiguous-negation`) | negação pós-nominal |
| T30 | Implement it, doesn't need tests. | `plan`: dev → cr | `doesnt`; regra 3 |
| T31 | Fix the bug but don't touch the tests. | `plan`: dev → cr | `dont`; regra 3 |
| T32 | Fix the deploy script. | `forbidden` | `deploy` é ação em `en` (falso positivo conservador aceito, seção 17) |
| T33 | Review the code, without changes. | `plan` `analysis`: cr; `read-only` | substantivo de alteração (regra 2) |
| T34 | Corrija o bug, no tests. | `clarification` (`mixed-language`) | `mixed` + `no` |
| T35 | Corrija o erro no deploy e faça o review. | `plan`: dev → qa → cr → coord | empréstimos neutros; locução "fazer review" |
| T36 | "Implemente, mas não altere os testes." com um caractere de formato invisível dentro de "não" (U+200B ou U+2060) | igual a E1 | remoção de Cf |
| T37 | Corrija o bug e implemente o filtro. | `plan`: dev (um passo) → qa → cr → coord | 7.6, item 2 |
| T38 | Implemente a tela de login com autenticação e documente. | `clarification` (`plan-too-large`) | 7 agentes |
| T39 | Implemente sem QA. / Implemente sem o coordinator. | `plan`: dev → cr / `plan`: dev → qa → cr, sem consolidação | nomes de agentes como tópicos |
| T40 | Documente, mas não mexa no README. | `clarification` (`conflicting-intents`) | exclusão do principal |
| T41 | Implemente, a menos que precise mudar o CI. | `plan`: dev → qa → cr → coord; `no-ci-changes` | exceção |
| T42 | Nunca deixe de revisar. | `clarification` (`double-negation`) | regra 1 |

Variações obrigatórias adicionais: cada linha também com maiúsculas, sem acentos e com espaços extras; E7/T03 com "E-mail" e "e-mails"; T07/T08 com "pule"/"omita"; T23 com "abra um PR" e "open a pull request" (`en`).

## 8. Prévia de permissões — **[PROP]**

A prévia mostra o que a execução futura exigiria e por que ela não acontece. Nunca é autorização (R14).

- **Passos com escrita** (`implementation`, `test`, `documentation`, `ci`): `action: "write/isolated-workspace"`; `engineRule` é a regra que `PermissionEngine.evaluate` **[IMPL]** devolve hoje para o agente (hoje sempre `isolation-unavailable`, porque o isolamento é avaliado antes da governança).
- **Passos sem escrita** (`analysis`, `review`, `consolidation`): `action: "read"`; o Permission Engine **não é consultado** e `engineRule` é `null`, porque a decisão de leitura com caminho genérico seria `read-allowed` e induziria a erro enquanto R-02 está aberto.
- Em todos os passos: `executable: false` e `blockedBy: ["A-M3", "R-01", "R-02", "R-03", "executor-not-implemented", "isolation-disabled"]`.
- A prévia não é gravada como decisão, não é aceita como entrada por nenhuma rota ou componente e não habilita transição. A 5B terá de consultar o Permission Engine no momento de cada ação, com o caminho real, tratando erro como negação. Teste estático: nenhum módulo fora do Orchestrator e do dashboard importa o tipo da prévia.
- O marcador de governança gera só um aviso no plano; não há prévia `governance-path` na 5A.

## 9. Máquina de estados das tarefas

### 9.1 Transições

```text
            (5A)                         (5B — BLOQUEADO)
 [criação] ──► planned ──approve──► queued ──start──► running ──► completed | failed | blocked
                 │                    │                  │            blocked ──► queued | cancelled
                 └──cancel──► cancelled ◄──cancel────────┴───── cancel (com executor)
```

| Transição | Quem | Habilitada na 5A | Eventos (um lote pela Unit of Work) |
|---|---|---|---|
| criação → `planned` | Orchestrator, via Task Manager | Sim | raiz v1 `planned`; por passo: filha v1 `planned` + atribuição v1 `proposed` |
| `planned → cancelled` | Pessoa usuária | Sim | raiz, todas as filhas e todas as atribuições → `cancelled`, com o mesmo `ended_at` |
| `planned → queued` | Pessoa usuária (aprovação) | **Não [BLOQ]** | — (`invalid-transition`) |
| `queued → running` e seguintes | Agent Engine | **Não [BLOQ]** | — |
| `queued → cancelled` | Pessoa usuária | Não (inalcançável na 5A) | — |

A tabela do Task Manager é **mais restrita** que a do contrato. Liberar uma transição exige mudar a tabela, com teste e revisão de segurança.

### 9.2 Cancelamento consistente — **requisito obrigatório**

- **Um lote:** o cancelamento estagia todos os eventos (raiz, filhas e atribuições) e os publica pela Unit of Work (seção 4.2): todos ou nenhum.
- **Ordem:** etapas 1–10 da seção 4.3; depois, na etapa 11:
  1. **Cancelamento já realizado:** raiz em `cancelled` com a invariante da projeção válida → `200` com o `TaskDto` atual, sem novos eventos; a nova chave é gravada com essa resposta. O **valor** de `If-Match` não é comparado (a versão mudou pelo próprio cancelamento), mas o cabeçalho continua obrigatório (etapa 5). Invariante violada → `503 storage-inconsistent` e falha fechada do chat.
  2. **Comparação de versão:** `If-Match` diferente da versão atual da raiz → `412 version-mismatch`.
  3. **Pré-condições de estado:** raiz em `planned` (outro estado → `409 invalid-transition`); todas as filhas em `planned` e todas as atribuições em `proposed` (divergência → `503 storage-inconsistent` e falha fechada do chat).
  4. **Unit of Work**; divergência defensiva de `rev` → `409 concurrent-change`.
- **Invariante da projeção:** raiz `cancelled` ⇔ todas as filhas `cancelled` ⇔ todas as atribuições `cancelled`; verificada em teste e a cada leitura de tarefa. Violação → `503 storage-inconsistent`.

## 10. Integração com o dashboard — **[IMPL]** (passo 9, 2026-12-16)

Implementado em `apps/dashboard/src/services/chat/` e `apps/dashboard/src/features/chat/`, com as decisões registradas na seção 13.5 (linhas "Passo 9"). No PUBLICADO (Pages) o item "Conversas" não aparece e nenhum provedor, rota, cabeçalho de idempotência ou orquestrador de chat entra no bundle (H6; `check-bundle`); os componentes visuais da tela ficam no bundle, sem rede e inalcançáveis.

Preservados sem reconstrução: tokens visuais, componentes (`Icon`, `SourceBadge`), cena 3D com os nove personagens (`VirtualOfficeScene.tsx`, `OfficeRoom.tsx`, `AgentCharacter.tsx`), inspetor e navegação atual.

| Item | Proposta |
|---|---|
| Provedor | `ChatProvider` ao lado dos providers atuais: `RuntimeChatProvider` (LOCAL), `DemoChatProvider` (DEMO) e `UnavailableChatProvider` (PUBLICADO, sem campo de envio) |
| DEMO | `packages/orchestrator` executado no navegador, **sem persistência** (memória da aba) e **sem execução**. Selo "DEMO — simulação local, nada é salvo nem executado" no cabeçalho da conversa e em cada plano; nenhuma tarefa aparece como em andamento; no escritório 3D, só o destaque "proposto" |
| Navegação | Novo item "Conversas" na barra lateral e na navegação inferior (5 itens; hoje são 4 em `mocks/dashboard.ts`) |
| Tela Conversas | Lista de conversas e conversa ativa (`role="log"`, `aria-live="polite"`); campo com rótulo, contador de caracteres, Enter envia e Shift+Enter quebra linha; texto **sempre como texto puro** |
| Identificação | Orquestrador com selo "Orquestrador · sistema"; pessoa usuária com o selo da fonte |
| Cartão do plano | Passos com sigla e cor do agente, papel, fase, justificativa, restrições e exclusões com os termos de origem, prévia rotulada "prévia — não executável nesta etapa" com `blockedBy`, estado da atribuição e aviso de execução bloqueada; ação **Cancelar plano**; nenhuma ação de aprovar |
| Tarefas | Lista filtrável por estado, sempre com a conversa de origem |
| Tempo real | `chat.message` e `task.updated` no stream SSE existente (aberto pelo proxy com o token de escrita quando o chat está ativo), filtrados por `conversationId` |
| Inspetor | "Tarefas e conversa" passa a "Tarefas deste agente": atribuições propostas para o agente selecionado, lidas pelas rotas de chat; "Eventos relacionados" continua usando `actor_agent_id`, que eventos de planejamento não têm |
| Escritório 3D | Destaque "proposto no plano" como propriedade nova da estação, sem alterar pose, cor de estado nem animação (derivadas só de `status`, R8) |
| Textos atuais | Com o chat ativo, "Fonte: runtime local (somente leitura)" e o texto do piso do modo LOCAL (`VirtualOffice.tsx:30-34`) passam a mencionar "planejamento sem execução" |
| Avisos permanentes | "Histórico em memória: perdido ao reiniciar o runtime"; "Execução indisponível nesta etapa"; em DEMO, o selo de simulação local |
| Reinicialização | Detecção pela troca de `startedAt` em `/api/status`; descarte do estado de chat em cache e aviso "o runtime foi reiniciado; histórico anterior indisponível" |
| Status | Aceita status 1.0 e 2.0 **antes** de o runtime poder emitir 2.0 (seção 15.1, passo 3); o painel de saúde rotula `planning-write-api` e mostra o bloco `chat` |
| Responsividade | Tela Conversas e cartão do plano verificados em desktop, tablet e celular, com a cena 3D e o seletor acessível inalterados |

## 11. Persistência

- **Armazenamentos da 5A:** `ConversationStore`, `PlanRepository` e `IdempotencyStore` em memória; Event Store em memória **[IMPL]**.
- **Reinicialização:** conversas, mensagens, planos, tarefas e chaves de idempotência são perdidos. A perda é explícita: aviso permanente, detecção por `startedAt` e documentação.
- **Sem exclusão de conversas na 5A** (Q1). Capacidade esgotada só se resolve reiniciando; com isso, a reinicialização é também o único meio de apagar o texto das conversas (exceção registrada na seção 13.2).
- **Capacidade:** cada armazenamento recusa com seu código 503 (seção 5.3); nenhuma remoção automática de conversas, mensagens, planos ou eventos; só entradas de idempotência expiradas são removidas.
- **Falhas:** Unit of Work com restauração e falha fechada do chat (seção 4.2).
- **Orçamento de eventos:** plano no limite (5 passos) = 11 eventos; cancelamento = mais 11; cerca de 450 planos cancelados, ou 900 não cancelados, antes de encher o Event Store padrão.
- **Futuro:** `ConversationRepository`, `PlanRepository`, `IdempotencyStore` e `EventStore` (com `stageBatch`) são as interfaces que uma implementação PostgreSQL (Bloco 7) terá de cumprir; exige ADR própria.

## 12. Segurança

### 12.1 Matriz da nova superfície

> A coluna "Estado" reflete a revisão 6 (proposta). O estado implementado e testado de cada controle está na seção 13.5 e em `docs/dashboard-risk-assessment.md`, seção 10. Uma marca **[PROP]** que ficou nesta tabela **não** quer dizer que o controle falte no código: quer dizer que esta tabela não foi atualizada linha a linha. Atualização documental de 2026-12-17: só as linhas de superfície desligada, processos locais, token de escrita fora do proxy e clickjacking, porque o estado delas foi conferido no código ou nas decisões da seção 13.4; o estado anterior está entre parênteses.

| Tema | Risco | Controle proposto | Estado |
|---|---|---|---|
| Superfície desligada por padrão | Escrita exposta sem intenção | `AGENTES_RUNTIME_CHAT_ENABLED=false`; desligado, nenhuma rota nova responde | **[IMPL]** (passo 7; `apps/runtime/src/config.ts`, só `true`/`false`, padrão `false`; antes [PROP]) |
| Autenticação | Portador do token atual passaria a escrever ou ler conversas (inclusive o Publisher) | Token de escrita separado e diferente do de leitura, exigido em todas as rotas de chat e nos eventos SSE de chat (seção 5.5); tempo constante | **[PROP]** |
| Autorização | Usuário único local | Escopos por token; sem autorização por usuário (limite documentado) | **[PROP]** |
| CSRF / outras páginas | O proxy injeta o token | Lista fechada de rotas e métodos; caminho canônico (sem `//`, `\`, `%`, `.`/`..`); espaço de nomes do chat fora da lista recusado; `Content-Type: application/json`; `x-agentes-dashboard: 1`; `Host` e `Origin` fixos (`127.0.0.1:<porta>`, K9) nas rotas de chat e no stream com eventos de chat; `Sec-Fetch-Site: same-origin` **obrigatório** em POST; OPTIONS, HEAD e PUT recusados; testes no estilo S2-01 (`test/proxyGuard.test.ts`, `test/chatProxy.test.ts`) | **[IMPL]** (passo 8) |
| Processos locais | Forjar cabeçalhos no proxy | Risco residual (seção 5.5); aceitação formal pendente (seção 13.3) | **Aceito** em 2026-12-14 (H2, opção A, M8), com os reforços K9–K11 implementados no passo 8 (antes: Pendente) |
| Origem / DNS rebinding | — | Caminho do proxy: `allowedHosts` do Vite + guarda (o runtime não recebe `Origin`, S-03). Cliente direto: `Host` e `Origin` (se presente) no runtime | **[IMPL]** |
| Validação de payload | Corpo malicioso, JSON gigante, protótipo | Limite antes de ler; parser estrito; NFC; controles e bidi recusados | **[PROP]** |
| Esgotamento | Enchente de mensagens | Rate limit, capacidades, invariante de idempotência, 503 em falha fechada | **[IMPL]** (R-05 mitigado em 2026-12-16; seção 13.5) |
| Atomicidade | Estado parcial entre armazenamentos | Seção 4.2 | **[PROP]** |
| Isolamento | Mistura de históricos | Seção 6.3 | **[PROP]** |
| SSE | Conteúdo de conversas no stream | Eventos de chat só para streams com token de escrita; eventos ≤ 64 KiB; buffer de 1 MiB **[IMPL]**; nada de conversa em `/api/status` | **[PROP]** |
| XSS | Texto do usuário exibido | Texto puro via React; sem `dangerouslySetInnerHTML` | **[PROP]** |
| Injeção de instruções e negações | Menções negativas lidas como pedido | Seção 7.4; `forbidden` só para ação afirmativa; dúvida → `clarification`; nada executa | **[PROP]** |
| Prévia tomada como autorização | Execução baseada em decisão antiga | R14, seção 8 (`executable: false`) | **[PROP]** |
| Publicação | Dados de planejamento no snapshot público | Seção 12.2 | **[PROP]** |
| Logs | Conteúdo em logs | O runtime não registra texto, títulos nem IDs de conversa; só códigos de motivo em `stderr`. O servidor do Vite registrava a URL em erros de proxy (K11): no modo `runtime`, `withRedactedProxyErrors` troca as linhas `http/ws proxy (socket/bypass) error` por um texto fixo, sem URL, pilha nem objeto do erro. Limite: com `DEBUG=vite:proxy`, o depurador do Vite imprime a URL diretamente (não usar no modo LOCAL com conversas reais) | **[IMPL]** (passo 8) |
| Token de escrita fora do proxy | Publisher ou outro processo herdando o token do shell | Publisher recusa iniciar com `AGENTES_RUNTIME_WRITE_TOKEN` no ambiente (K10); token definido só no processo do Vite | **[IMPL]** (K10: `apps/publisher/src/config.ts:77`; o Vite só usa o token com o chat ligado, `apps/dashboard/vite.config.ts:75`; antes [PROP], revisão 6) |
| Clickjacking com chat DEMO no Pages | O artefato do Pages é o build DEMO (`deploy.yml`, "Verify bundle (DEMO, the published artifact)"; `README.md:19`). Com D4, o campo de chat do DEMO fica no site público, que não tem proteção contra enquadramento (meta CSP ignora `frame-ancestors`). A aceitação atual do risco supõe "site sem ações" (`dashboard-risk-assessment.md` §5, §8.6; N9) | Impacto avaliado como baixo (nada é gravado nem enviado; `connect-src 'self'`; orquestrador local na aba), mas a premissa de um risco aceito por humano muda (K12). Selo DEMO informando que o texto não sai da aba | **Decidido** (H6, 2026-12-14): chat DEMO só local (`npm run dev`); nenhum build usa provedor de chat (`selectChatProvider.ts`: `UnavailableChatProvider`) e o item "Conversas" não aparece no Pages; a premissa "site sem ações" continua válida (antes: Pendente) |

### 12.2 Contratos de status e de snapshot público (D6, D7, Q2)

**Evidência no código:** `packages/contracts/src/status.ts` define `control: "read-only-api"` como literal, e `parseSecurityPosture` recusa outro valor; o runtime passa o próprio status pelo parser antes de enviá-lo (S-06). `packages/contracts/src/publicSnapshot.ts` importa `parseSecurityPosture` e `SECURITY_POSTURE`. `apps/publisher/src/collect.ts:87` só aceita status 1.0. `RuntimeAgentProvider.ts:160` só aceita status 1.0.

**Especificação:**

| Situação do runtime | Status emitido | Dashboard (LOCAL) | Publisher | Snapshot público |
|---|---|---|---|---|
| Chat **desativado** (padrão) | **1.0**, inalterado | Aceita | Publica como hoje | **1.0 inalterado** |
| Chat **ativado** | **2.0** (abaixo) | Aceita (depois do passo 3 da seção 15.1) | **Falha fechada** com a mensagem abaixo | Nenhum snapshot é gerado |
| Qualquer estado, com evento de `source = agentes://runtime/planning` em `/api/events` | — | — | **Falha fechada** | Nenhum snapshot é gerado |

**Status 2.0:** todos os campos da 1.0, com `security` validado por `SECURITY_POSTURE_V2` (igual à 1.0, exceto `control: "planning-write-api"`); `rejected` acrescido de `writeForbidden` e `rateLimited`; bloco novo `chat: { mode: "normal" | "fail-closed"; conversations: { stored; capacity }; textBytes: { stored; capacity }; idempotency: { stored; capacity } }`, só com contagens. `SECURITY_POSTURE`, `parseSecurityPosture` e o parser 1.0 **não mudam**; o snapshot público continua usando a postura 1.0 e um teste garante que `parsePublicSnapshot` recusa `planning-write-api`.

Mensagem da falha fechada do Publisher: "publicação indisponível com o chat ativo ou com eventos de planejamento; reinicie o runtime sem `AGENTES_RUNTIME_CHAT_ENABLED`".

**Consequências:**

- **Incompatibilidade real só no status local**, e só com o chat ativo; por isso só ele ganha versão 2.0. O Publisher aceita **somente** status 1.0.
- **Snapshot público:** contrato 1.0, parser, índice e leitura em PUBLICADO ficam inalterados. Snapshots anteriores continuam válidos; **não há migração**.
- **Nenhum dado de planejamento é publicado:** nem conversas, mensagens, planos, atribuições ou eventos de planejamento, nem itens, totais ou contagens. Como o chat é lido só na inicialização, publicar exige reiniciar sem chat, o que também apaga o histórico em memória.
- **Mudança futura:** publicar estatísticas de planejamento ou publicar com o chat ativo exige decisão de privacidade específica e, se necessária, nova versão do snapshot.

### 12.3 Bloqueios preservados

Permanecem em vigor, sem alteração por esta proposta:

- **A-M3** adiado e não corrigido; **R-01, R-02 e R-03** abertos e bloqueando qualquer executor e qualquer envio de conteúdo a provedores;
- **R-05** mitigado (seção 13.5: `Connection: close` e verificação de timeouts a cada 2 s; um processo local sem token ainda ocupa vagas por até ~12 s); **R-06** aberto; **R-04** corrigido (ADR 0001);
- **Model Gateway desativado**; nenhuma chamada a provedores externos; nenhum envio de conteúdo privado a terceiros;
- **Docker desativado**; isolamento desativado;
- **nenhum executor**, Agent Engine ou Tool Registry;
- **nenhuma escrita no repositório original**, nem em qualquer workspace;
- **nenhuma leitura de arquivos** pelo chat ou pelo orquestrador;
- **Permission Engine inalterado**, apenas consultado para a regra de escrita exibida na prévia.

### 12.4 O que a 5A pode e não pode implementar

- **Pode**, antes da liberação dos executores: contratos de chat, status 2.0 e plano; aceitação do status 2.0 no dashboard; orquestrador determinístico puro; armazenamentos em memória com Unit of Work; Task Manager restrito a `planned`/`cancelled`; idempotência e rate limit; guarda do proxy; telas do dashboard; destaque no 3D; **rotas de chat somente depois da revisão de segurança do desenho e do aceite humano (Q4; seção 15.1, passo 6) e atrás de `AGENTES_RUNTIME_CHAT_ENABLED`**.
- **Não pode:** aprovação, filas de execução, Agent Engine, Tool Registry, leitura de arquivos, Model Gateway, escrita em qualquer workspace, publicação.

**O que bloqueia a 5B:** A-M3, R-01, R-02, R-03; isolamento e Docker (Arquitetura B); executor integrado ao Permission Engine; Tool Registry; autorização humana por tarefa; `writeScope` do `qa-engineer` incompatível com a localização dos testes; política de envio de conteúdo a provedores (R-02); ADR própria de execução.

## 13. Decisões humanas

### 13.1 Registradas (2026-11-24)

| ID | Status | Decisão | Onde se aplica |
|---|---|---|---|
| D1 | **Aprovada** | Bloco 5 dividido em 5A (conversas, mensagens, planejamento e orquestração determinística) e 5B (aprovação e execução, bloqueada por segurança) | R1, R9; seções 9 e 15 |
| D2 | **Aprovada** | Tabela de roteamento em `packages/orchestrator`, validada contra o catálogo existente | R3; seção 7.2 |
| D3 | **Aprovada** | `AGENTES_RUNTIME_WRITE_TOKEN` separado do token de leitura; o Publisher nunca tem acesso a ele | R6, R15; seções 5.5 e 12.1 |
| D4 | **Aprovada com condições** | DEMO pode ter orquestrador determinístico local, sem persistência e sem execução. Condições: modo DEMO claramente identificado; nenhum dado fictício apresentado como execução real | R10; seção 10 |
| D5 | **Aprovada** | PUBLICADO permanece somente leitura e sem chat | R10; seção 10 |
| D6 | **Modificada** | Reavaliar status (local) e snapshot público separadamente; o LOCAL pode ter postura de planejamento com escrita controlada; o snapshot público continua somente leitura; não alterar o contrato público sem incompatibilidade real; documentar compatibilidade e migração | R11, R13, R16; seção 12.2 |
| D7 | **Modificada** | Na 5A, nenhuma conversa, mensagem, plano, atribuição ou evento de planejamento nos snapshots públicos, nem contagens; futuras estatísticas exigem decisão de privacidade específica | R13; seção 12.2 |
| D8 | **Aprovada com condições** | Limites de retenção em memória mantidos. Condições: tratamento explícito de capacidade, falhas e reinicialização; nenhum dado descartado silenciosamente | R7, R12; seções 4.2, 5.4 e 11 |

### 13.2 Decisões Q1–Q4 (aprovadas em 2026-11-26)

| ID | Status | Decisão | Condições registradas | Onde se aplica |
|---|---|---|---|---|
| Q1 | **Aprovada** | Sem exclusão de conversas na 5A | Exceção a `SECURITY-BASELINE.md` §3.4 ("mecanismos de correção e exclusão quando necessários"), registrada conforme §7: controle não atendido — exclusão de conversa; motivo — 5A em memória, sem retenção além do processo; risco residual — o texto permanece até a reinicialização; mitigação — reinicialização apaga tudo, nada é publicado nem persistido em disco; responsável — o responsável humano do projeto (decisão de 2026-11-26); validade — até qualquer persistência em disco ou o Bloco 7; plano — rota de exclusão reavaliada com retenção e auditoria. Limites revistos para não exigir reinicialização em uso normal (seção 5.4) | Seções 5.4, 11 |
| Q2 | **Aprovada com condições** | `control: "planning-write-api"` no status 2.0 e o nome `AGENTES_RUNTIME_CHAT_ENABLED` | (a) `SECURITY_POSTURE`/`parseSecurityPosture` 1.0 e o snapshot público inalterados, com postura 2.0 separada (R16); (b) o dashboard aceita 2.0 antes de o runtime poder emiti-lo (seção 15.1, passo 3); (c) Publisher em falha fechada explícita com a mensagem da seção 12.2; (d) campos de observabilidade do 2.0 definidos (bloco `chat`, contadores `writeForbidden` e `rateLimited`); (e) testes da seção 14 | R11, R13, R16; seção 12.2 |
| Q3 | **Aprovada parcialmente** | Estrutura do roteador aprovada (classes, pesos, limiar, cláusulas, polaridade, precedência, ordem de avaliação). **Vocabulário da revisão 4 não aprovado** | Corrigir A2–A4 e M1–M5 (feito nesta revisão como vocabulário v2, que **aguarda aprovação**, seção 13.3); a matriz T01–T42 (seção 7.9) é teste obrigatório | Seção 7 |
| Q4 | **Aprovada** | Revisão de segurança do desenho por subagentes isolados **e** revisão humana obrigatória antes de qualquer rota POST | Subagentes: contexto novo, somente leitura, sem o histórico da implementação; são do mesmo modelo do implementador e não substituem a revisão humana (na ADR 0002, a 2ª rodada refutou correção da 1ª). Portão: nenhum achado crítico ou alto aberto e aceite humano registrado | Seções 12.4, 15.1 |

### 13.3 Pendências humanas (sem decisão)

| ID | Pendência | Bloqueia |
|---|---|---|
| H1 | Aprovar o vocabulário v2 da seção 7.2 e as regras da seção 7.4 desta revisão (condição de Q3) | Passo 4 da seção 15.1 |
| H2 | Aceitar formalmente o risco residual do proxy local para escrita (seção 5.5), ou exigir outra solução | Qualquer rota POST (passo 7) |
| H3 | Consolidar a base: commitar ou isolar o trabalho dos Blocos 3/4, versionar as ADRs 0002/0003 e obter o CI remoto (achado A6); aceite humano pendente das revisões dos Blocos 1–4 | Passo 1 da seção 15.1 |
| H4 | Autorizar alterações em arquivos de governança (`packages/contracts/**`, `apps/runtime/src/config.ts`) e nos testes afetados (seção 16.1) | Passos 2 e 7 |
| H5 | Revisar e aceitar as revisões 5 e 6 da ADR (relatório: `adr-0003-revisao-tecnica.md`) | Todos |
| H6 | Decidir se o chat DEMO (D4) pode ir ao site público do Pages, dado que a aceitação do risco de clickjacking supõe um site sem ações (K12); alternativas: aceitar com registro, manter o chat só no DEMO local (`npm run dev`), ou adiar até haver proteção contra enquadramento | Passo 9 da seção 15.1 (DEMO) |

Notas sobre as pendências (revisão 6): H1 inclui as notas K2–K6 (seções 7.3 e 7.6). H2 tem as alternativas e os reforços K9–K11 na seção 5.5 e no relatório. H4 inclui a proposta de ampliação das listas do A-M3 para os arquivos dos Blocos 3, 4 e 5A (relatório, seção H4), **sem aplicação**.

### 13.4 Decisões H1–H6 (responsável humano, 2026-12-14)

As pendências da seção 13.3 foram decididas assim. A tabela da seção 13.3 é mantida como registro do que estava pendente.

| ID | Decisão | Condições e limites registrados |
|---|---|---|
| H1 | **Aprovado** o vocabulário v2 (seções 7.2 e 7.4), com: **K2** — idioma determinado no início do processamento; `no` neutro só em mensagens `pt`; **K3** — mensagem só com tópicos, sem verbo ou intenção, resulta em `no-intent`; **K4 opção (c)** — mudança relacionada a CI aciona revisão de segurança, e pedidos como "Corrija o README" vão ao `documentation-engineer`; **K5 opção (b)** — expressões de preservação ("sem quebrar") pedem esclarecimento, sem alterar T09; **K6 opção (b)** — só o texto do aviso é corrigido, sem alterar T18/E14 | Testes para cada regra; nenhuma outra regra do roteador muda |
| H2 | **Opção A aprovada**; risco M8 **formalmente aceito** nesses limites, com os reforços **K9** (origem fixa e validada; `Sec-Fetch-Site` obrigatório em POST), **K10** (Publisher recusa iniciar com o token de escrita no ambiente) e **K11** (logs sem URLs que exponham dados) | Não autoriza execução autônoma nem acesso irrestrito; testes de origem, requisições inválidas, cabeçalhos ausentes, exposição de segredos e Publisher; se os reforços forem insuficientes, a funcionalidade afetada é interrompida e as evidências apresentadas |
| H3 | **Resolvido** pela consolidação Git G1–G4 e G6 (ver `docs/roadmap.md`); merge da PR #1 depende de revisão humana independente (Política A da `main`) | — |
| H4 | **Autorizadas** as alterações em `packages/contracts/**`, `apps/runtime/src/config.ts` e testes diretamente relacionados, para: `VersionTracker.fork()` (passo 2a); contratos de chat, status 2.0 e eventos SSE novos (2b); `AGENTES_RUNTIME_CHAT_ENABLED=false` por padrão; token de escrita separado do de leitura; comportamento atual preservado com o chat desligado (API 1.0 somente leitura); Publisher sem acesso ao token de escrita | **Não inclui:** A-M3/K19, permissões dos nove agentes, execução de ferramentas, Docker, provedores reais, leitura ou escrita irrestrita. Mudança fora desses arquivos exige apresentar o impacto antes |
| H5 | **Aceita** a revisão 6 como arquitetura de referência do Bloco 5 | Condições e restrições da revisão 6 preservadas |
| Q4 | **Aceite humano condicionado** do portão Q4 (revisões independentes de segurança e de código sem achados críticos ou altos; correções em `13fc276`). Autorizados: passo 7 com as rotas atrás do flag desligado por padrão; falha fechada do Publisher com eventos de planejamento (`apps/publisher/src/collect.ts`); a regra de deduplicação da seção 7.6, item 5 (revisão obrigatória sempre depois da alteração); `.github/workflows/deploy.yml` só para executar os novos testes e verificar os tipos do `packages/orchestrator` | Não amplia permissões dos agentes nem altera a proteção da `main`; achados A2, A3, A6, A7, lacunas de intenção, concorrência HTTP, ausência de `await` e testes K9/K11 seguem obrigatórios |
| H6 | **Chat DEMO somente local** (`npm run dev`); o artefato do GitHub Pages continua no DEMO atual, sem chat e sem endpoints ou funcionalidades de escrita | — |

### 13.5 Correções autorizadas pelo responsável humano em 2026-12-16

Autorizadas em 2026-12-16 (missão de conclusão da 5A): A3, A6, A7, lacunas de intenção, passo 8 (K9, K11, A2), pendências de segurança da revisão do passo 7 e passos 9 e 10. Não autorizados: 5B, execução, Docker, provedores, chat no Pages, mudança de permissões dos agentes, proteção da `main`, push, merge e deploy.

| ID | Problema | Decisão aplicada | Testes |
|---|---|---|---|
| L-1 | "Fix the bug, no changes." gerava plano de alteração sem restrição: `no` só era marcador antes de termo do vocabulário | `no` em `en` também é marcador antes de quantificador universal ou substantivo de alteração (seção 7.4) | `packages/orchestrator/test/cases.ts` L1–L4, L8, L11 |
| L-2 | "Escreva testes, mas não altere nada." gerava passo de testes sob `read-only` | `read-only` é incompatível com qualquer intenção de alteração aceita em modo `change`; análise e revisão continuam válidas (L12) | L5–L10, L12, L15, L19, L22, L23; propriedade "plano `read-only` ⇒ `analysis`" em `properties.test.ts` |
| L-3 | Sem vírgula, "Review the code with no changes." perdia a intenção (`no-intent`) | `no` marcador abre cláusula, como `without` (seção 7.3, item 2) | L13, L14, L16 |
| L-4 | "Corrija o bug, nenhuma alteração." gerava plano sem restrição | `nenhum`/`nenhuma` são marcadores de negação só antes de substantivo de alteração; depois de outro marcador, concordância negativa (não é dupla negação); em frase descritiva ("nenhum teste passa") são neutros | L17, L18, L26–L28 |
| L-5 | "Corrija o bug, no changes." era `pt` e descartava o `no`; "no edits" e "no alterations" não eram reconhecidos | substantivos de alteração em inglês ampliados; em mensagem `pt`, `no` antes deles → `mixed-language`, sem torná-los indicadores de idioma | L20–L22, L25 |
| L-6 | Mudança de resultado para a mesma entrada | `rulesVersion` 3 (seção 7.2) | `matrix.test.ts`, `properties.test.ts` |
| A7 (pendência A7 da Q4) | Caracteres invisíveis (U+E0041, U+2060, U+3164, tags dentro de bandeira falsa, seletores de variação) eram aceitos e podiam esconder texto do usuário humano ("ASCII smuggling") ou mudar o que o roteador entende ("não\u3164altere" perdia a negação) | política da seção 5.4: lista permitida de Cf, bandeiras só RGI, preenchedores invisíveis recusados, seletores só depois de base compatível, no máximo 2 formatos seguidos, limite de 16 marcas (Mn, Mc, Me). Impacto avaliado: persa, árabe, hebraico, tailandês, khmer, índicas, vietnamita, mongol, CJK com IVS, keycaps e emojis compostos continuam aceitos; preenchedores Hangul isolados e seletores após letra latina deixam de ser aceitos | `scripts/chat-contract.test.mjs` (62 casos A7) e mutação (14 mutantes mortos); duas rodadas de revisão independente (achados Altos A7-1 "bandeira falsa" e A7-6 "ignoráveis não atribuídos" corrigidos) |
| A6 (pendência A6 da Q4) | Plano internamente inválido virava `503 storage-inconsistent` e escondia a diferença entre erro de geração e falha de armazenamento | `generation-failed` (500) para plano ou lote que viola o contrato, com diagnóstico fixo em `stderr` (`agentes-runtime chat generation-failed: plan` ou `batch`, sem conteúdo do usuário); `stageBatch` valida o envelope à parte: contrato violado, `event_id` repetido ou versões não contíguas **dentro do lote** → `invalid-event` (500); conflito com o estado publicado (versão ou `event_id` já registrados) → `conflict` → 503 `storage-inconsistent`; versão repetida dentro do lote também é `invalid-event`; nada é gravado e o chat não entra em falha fechada | `apps/runtime/test/chatCore.test.ts` (A6 e caminho estagiado) |
| A3 (pendência A3 da Q4) | Os 10 000 eventos eram compartilhados: o chat podia esgotar a capacidade do pipeline e vice-versa | `planningReserve` no Event Store: lotes de planejamento só usam a reserva (metade, com o chat ligado) e `append` só o restante; total ≤ `maxEvents`, sequência única e contígua, lote recusado inteiro, `restore` devolve a reserva e recusa desfazer se algo foi gravado depois do lote (falha fechada `restore-failed`, nunca apaga evento já notificado); sem chat, reserva 0 (comportamento anterior); com chat, `maxEvents` < 200 falha na inicialização (reserva mínima de 100). Limitação: o Event Store continua em memória e sem retenção; esgotada a reserva, o chat fica sem novos planos até reiniciar (bloco 7) | `eventStore.test.ts` (A3), `chatHttp.test.ts` (A3), `forkBenchmark.test.ts` (V08 com as duas partes cheias) |
| R-05 | Recusa antes de ler o corpo deixava a conexão aberta até o `requestTimeout`; timeouts só eram verificados a cada 30 s | resposta com `Connection: close` quando o corpo anunciado não foi lido; `connectionsCheckingInterval` 2 s (cabeçalhos incompletos liberam a vaga em ~10–12 s, antes ~30–40 s). Substitui a decisão "avaliado, sem mudança" da ADR 0001 para o runtime com chat e sem chat | `chatHttp.test.ts` (R-05), `server.test.ts` (R-05 slowloris) |
| SSE | Não havia teste de que o assinante de chat sai quando o stream fecha | `ChatService.subscriberCount()`; stream fechado pelo cliente remove o assinante e libera a vaga; token de leitura nunca assina | `chatHttp.test.ts` (SSE) |
| Ordem GET | `body-not-allowed` vem antes da autenticação nas rotas GET de chat | mantido: é a mesma ordem das rotas preexistentes (ADR 0001), não revela dado e evita ler corpo de quem não se autenticou | — |
| A-H | `invalid-header` cobria casos não listados na seção 5.3 | lista explícita na seção 5.3; o código HTTP continua 400 | `apps/runtime/test/chatHttp.test.ts` (V10/V17) |
| Passo 8 / A2 | Token de escrita precisava chegar ao runtime sem passar pelo navegador nem pelo bundle | o token de escrita só existe no processo do Vite (`AGENTES_RUNTIME_WRITE_TOKEN`, lido só com `AGENTES_RUNTIME_CHAT_ENABLED=true`; igual ao de leitura → erro na inicialização); a decisão da guarda (rota → token) fica numa `WeakMap` por pedido e o `proxyReq` injeta só o token decidido (sem decisão, nenhum token); `check-bundle` recusa o nome e o valor do token de escrita e o nome do flag | `test/chatProxy.test.ts`; `check-bundle` negativo (injeção → rc 1) |
| Passo 8 / M-1 | Revisão independente: o stream recebia o token de escrita (eventos de chat) com origem derivada do `Host` | o stream só recebe o token de escrita com `Host`/`Origin` fixos; fora deles, abre com o de leitura (sem eventos de chat), preservando a observabilidade em `localhost` | `proxyGuard.test.ts` (M-1); `chatProxy.test.ts` (evento `chat.message` chega na origem fixa e não chega com `Host: localhost`); mutante morto |
| Passo 8 / B-1 | O http-proxy do Vite normaliza `//` e `\`, e IDs malformados caíam na regra de observabilidade: o token de leitura chegava a rotas de chat (o runtime recusava com 403) | caminho não canônico recusado; espaço de nomes `/api/conversations*` e `/api/tasks*` fora da lista fechada recusado | `proxyGuard.test.ts` (B-1); `chatProxy.test.ts`; 2 mutantes mortos |
| Passo 8 / B-2 | Vite com o chat ligado contra runtime com o chat desligado (ou outro token de escrita): o stream recebe 401 e a observabilidade fica sem tempo real | falha fechada, sem risco; **limitação documentada**: os dois processos precisam da mesma configuração de chat (README, seção LOCAL); o dashboard mostra o runtime como desconectado | — |
| Passo 9 | Interface do chat (seção 10) | `RuntimeChatProvider` (LOCAL: contrato + identidade de cada resposta, `Idempotency-Key`, envio pendente repetível só com a mesma chave, eventos SSE com versão que nunca regride, reinício detectado por `startedAt`), `DemoChatProvider` (só `npm run dev`; orquestrador e Permission Engine reais no navegador, em memória, DTOs conformes ao contrato), `UnavailableChatProvider` (PUBLICADO); tela Conversas, cartão do plano (prévia não executável, só Cancelar), inspetor "Tarefas deste agente", destaque "Proposto no plano" no 3D sem mudar animações | `chat.test.ts`, `chatUi.test.ts`, `chatProxy.test.ts`, `checkBundle.test.ts`; 2 mutantes de bundle e 6 de provedor mortos (M1, M2, B1, B2, B3, B11) |
| Passo 9 / revisão | Revisão independente (sem Crítico/Alto): M1 reconexão descartava o envio pendente (nova chave → plano duplicado); M2 falha ao ler o plano após envio aceito parecia falha do envio; M3 navegação inferior com 5 itens; M4 plano cancelado divergia entre LOCAL e DEMO; M5 itens da seção 10 faltando; B1–B12, I1–I3 | M1/M2: envio pendente preservado na recarga e na troca de conversa, `send()` devolve se foi aceito; M3: grade por coluna automática; M4: **plano gravado imutável** nos dois modos, estado exibido do passo derivado da tarefa (`displayedAssignment`); M5 implementado; B1 identidade, B2 versão, B3 corrida de troca, B8 acessibilidade, B9 falha de carga, B11 ordem, B12 sem item no Pages; I4 (conversas sem título pela UI) registrado como limitação | testes nomeados M1, M2, M5, B1, B2, B3, B11 em `chat.test.ts`; `chatUi.test.ts`; mutação |
| Passo 9 / re-revisão | Re-revisão independente das correções (sem Crítico/Alto; M1–M5, B1–B12, I1–I3 confirmados): N1 o 500 sem corpo do proxy do Vite (conexão caída depois da gravação) descartava o envio pendente → plano duplicado; N2 envio pendente repetível depois de expirar a chave de idempotência do runtime (15 min) → plano duplicado; N3 cartão "Carregando plano..." eterno para planos não lidos; N4 falha ao ler o plano após envio aceito parecia falha de envio; N5–N9 (repetir offline, "Cancelado · proposto" no inspetor, "somente leitura" com chat ativo, erro do DEMO entre conversas, foco ao abrir a aba); N10 rascunho único, rajada de recargas, IDs sem codificação | N1: só erro **com código do runtime** descarta o pendente; N2: pendente vale 14 min (`PENDING_MAX_AGE_MS`), depois é descartado com aviso para conferir o histórico, nunca reenviado sozinho; N3: `plansLoading` distingue "carregando" de "não carregados"; N4: texto específico e recarga da lista; N5–N9 corrigidos; N10: rascunho por conversa, recarga por evento inválido no máximo a cada 5 s, `encodeURIComponent` nos IDs | testes N1, N2, N3/N4, N3, N5, N8 em `chat.test.ts`; `chatUi.test.ts` (N3, M4/N6); mutantes N1–N5 mortos; inspeção visual repetida sem erros |
| Intermitências (`status.test`, `proxy.test`, `server.test`) | Um arquivo de teste inteiro falha sem reportar subteste nem stderr (sessão anterior: `status.test`; 1ª réplica de CI do passo 10: `proxy.test`) | **Investigada na estabilização (2026-12-16).** Instrumentação fora do repositório: módulo pré-carregado em cada processo de teste (`--import`) que grava, de forma síncrona, início, exceções (`uncaughtExceptionMonitor`) e o evento `exit`; reporter que grava `exitCode`/`signal` da falha. Estresse: 40 iterações com cópia nova (runtime + dashboard) e 61 iterações (cópia nova a cada 3). Reproduzida 2 vezes: `status.test` (sem `exit`, sem exceção) e `server.test` com **`exitCode` 3221226505 = 0xC0000409** (`__fastfail`/abort nativo do Windows), ~0,5–1,3 s após o início, durante a carga dos módulos, sem nenhuma mensagem no stderr. **Conclusão:** falha nativa silenciosa do processo `node.exe` (v24.15.0) nesta máquina Windows, não do código dos testes nem da aplicação (arquivos diferentes, nenhum caminho JS executado; os mesmos arquivos passam em todas as outras execuções). Todas as ocorrências foram na 1ª execução de uma cópia recém-criada (no estresse 2: 1 de 21 execuções do runtime com cópia nova, 0 de 40 sem cópia nova — correlação, não prova). **Descartadas com evidência:** erro JS (sem exceção nem `exit`), perda de stderr (40/40 stacks preservados em teste controlado), reutilização de PID (só `child.kill` por handle), `process.exit` do Vite (o runner nunca fecha o stdin dos filhos), detecção do antivírus (sem eventos do Defender), corrida no cache do Vite. **Não determinado:** a origem exata do `__fastfail` (defeito do Node/V8 ou DLL de terceiros injetada); a ausência de eventos WER não é conclusiva, porque a libuv usa `SEM_NOGPFAULTERRORBOX`. Próximo passo, que exige autorização (configuração global): `LocalDumps` do WER para `node.exe` e análise do dump, ou comparação com outra versão do Node. **Risco pendente:** no CI uma ocorrência derruba o job (falha fechada); o CI remoto (Linux) nunca apresentou o sintoma | `scratchpad` (fora do repositório): `flake/diag.mjs`, `flake/exitrep.mjs`, `flake/stress*.log` |
| Estabilização / L-7 | Lacunas de vocabulário (5 frases abaixo) geravam plano de alteração sem a restrição; "Review the code and change nothing." gerava plano `change` | Autorizado pelo responsável em 2026-12-16 (etapa de estabilização, além de H1). Novo marcador `read-only` (locuções "somente/apenas/só/unicamente/exclusivamente (para/de) leitura", "leitura somente/apenas", "modo leitura", "zero/0 alterações/mudanças/modificações/arquivos/edições", "nada deve ser alterado", "nada muda", "nada de alterações", "deixe/mantenha tudo intacto/inalterado/como está"; "read only", "read-only", "readonly", "view only", "zero/0 changes/edits/files/writes", "no files"/"no file changes"/"no writes" em `en`, "change/modify/edit/touch/alter/update nothing", "nothing changes", "nothing should/must… change / be changed", "leave/keep everything/all unchanged/untouched/intact/as is") e "nenhum arquivo" fora do escopo de um marcador: impõem `read-only` à mensagem; com intenção de alteração afirmada → `incompatible-constraint` (regra existente, `plan.ts`); dentro de escopo negado → `double-negation`, salvo reforço depois de objeto de alteração ("sem alterações (somente leitura)"); "no files" em `pt`/`mixed` → `mixed-language`. `rulesVersion` 4 | `cases.ts` RO1–RO83; `properties.test.ts` (bloco L-7: mais de 400 combinações pedido × restrição × posição/separador; revisão + restrição sempre gera plano de análise só com passos de leitura); mutantes mortos |
| Estabilização / 3ª revisão | Terceira revisão independente (N1–N10, L-7 e diff completo da 5A contra ADR, contratos e H1–H6; sem Crítico/Alto). Médios: envio pendente único (enviar em outra conversa apagava o pendente de A → plano duplicado ao voltar); "no files" e variações em inglês; documentação sem L-7/v4. Baixos: "unicamente/exclusivamente de leitura"; variações não cobertas; "nenhum arquivo" fora da janela; reforço tratado como dupla negação; falsos positivos; foco pendente; V22 sem teste estático; mensagem do Publisher com status 2.0; afirmação "nenhum código de chat no bundle" | Envio pendente **por conversa** e texto "Sem confirmação do runtime: a mensagem pode ter sido gravada…" para falha sem resposta; relógio monotônico; vocabulário acima; foco só para a conversa pedida; V22: `apps/runtime/test/previewProducers.test.ts` (produtores autorizados da prévia: contrato, `chatService.ts` — que materializa o plano e, por isso, é o produtor do runtime —, cartão do plano e chat DEMO); V21: Publisher falha com `PLANNING_UNAVAILABLE` também com status 2.0; textos sobre o bundle corrigidos; seção 12.1 remete a esta seção | `chat.test.ts` ("3ª revisão M1"); `chat-guard.test.ts`; `previewProducers.test.ts` (com prova negativa); mutantes mortos |

As 5 lacunas antes listadas aqui ("Fix the bug and change nothing.", "Fix the bug, read only.", "Corrija o bug, somente leitura.", "Corrija o bug, zero alterações.", "Corrija o bug, nenhum arquivo.") foram corrigidas na linha L-7. **Limitações conhecidas** (nada é executado; o plano continua só planejamento): (a) variações ainda não cobertas geram plano sem a restrição, por exemplo restrição com objeto explícito ("leave the code unchanged", "mantenha o código intacto"), "only read", "read access only", "nenhum dos arquivos" e paráfrases livres; (b) falsos positivos conservadores, que pedem esclarecimento em vez de plano: "somente leitura"/"readonly" como nome de funcionalidade ("Implemente o modo somente leitura", "Fix the bug where the readonly flag is ignored"), descrições ("nenhum arquivo compila") e restrição com escopo ("zero alterações nos testes" vale para a mensagem inteira, em vez de virar `no-test-changes`). Ampliações ficam para revisão do vocabulário com o responsável.

Continuam **sem decisão**: A-M3 e K19; R-01, R-02 e R-03; a ADR 0004 (5B) e suas decisões; Docker; execução real; provedores reais; VPS e PostgreSQL; outras mudanças de permissão. O portão Q4 (revisão de segurança do desenho por subagentes isolados **e** aceite humano antes de qualquer rota de chat) continua obrigatório.

## 14. Plano de testes — **[PROP]**

**Critério comum de aprovação** (vale para todas as linhas): cada caso é um teste automatizado com entrada fixa e resultado exato (igualdade estrutural de DTO, código HTTP e corpo `{ "error" }`, ou estado dos armazenamentos); nenhum caso depende de rede externa, modelo ou relógio real (relógio e gerador de IDs injetados). **Pré-condição comum:** runtime em processo, em loopback, com o `rulesVersion` vigente (4 desde 2026-12-16) e o catálogo atual; chat ligado só onde a linha disser. Os casos E1–E19 e T01–T42 (componente: Agent Routing + Orchestrator, puros) passam quando `outcome`, `reason`, intenções e modos, principal, a sequência de passos (`agentId`, `kind`, `phase`, `role`, `dependsOn`), as restrições e as exclusões são exatamente os da tabela.

| ID | Área | Componente | Casos |
|---|---|---|---|
| V01 | Contrato `chat.ts` | `packages/contracts` | Fixtures válidas aceitas; recusa de chaves extras, `__proto__`, tipos errados, IDs fora do formato, datas inválidas, texto com controle ou bidi, limites; `previewOnly` ≠ `true` ou `executable` ≠ `false` recusados; `outcome` só `plan`/`clarification`/`forbidden`; `reason` nulo se e somente se `plan`; `taskId` das mensagens coerente com o resultado; `IntentMatch` com exatamente um `primary`; eventos SSE com `conversationId` coerente; páginas como `Page<T>` |
| V02 | Contratos existentes | `packages/contracts` | `api.ts`, status 1.0, snapshot público 1.0 e eventos 1.0 continuam passando os testes atuais; `SECURITY_POSTURE` 1.0 idêntico; `parsePublicSnapshot` recusa postura com `planning-write-api`; `scripts/contracts-package.test.mjs` atualizado só no nome dos eventos SSE |
| V03 | `VersionTracker.fork()` | `packages/contracts` | Bifurcação independente: registrar na cópia não altera o original, **inclusive em agregado já existente** (versão nova, pendência e preenchimento de lacuna feitos só na cópia; K7); deduplicação, pendências e versões preservadas; eventos congelados |
| V04 | Status 1.0/2.0 | contratos, runtime, dashboard | Chat desligado → 1.0 com os valores de hoje; ligado → 2.0 com `planning-write-api`, bloco `chat` e contadores novos; runtime recusa emitir postura divergente; dashboard aceita as duas versões |
| V05 | Orquestrador (tabela) | Agent Routing, Orchestrator | **Todos** os casos E1–E19 (seção 7.5) e T01–T42 com variações (seção 7.9), fragmentos da seção 7.4 e o exemplo da seção 4.1, pelo critério comum acima; ≥ 100 frases no total; determinismo (100 execuções, mesmo resultado); cada agente alcançável; regras inválidas contra o catálogo derrubam a inicialização; casos que H1 decidir para K2–K6 |
| V06 | Vocabulário e normalização | Agent Routing | Formas verbais aceitas e recusadas (particípio); remoção de Cf; formas canônicas; ponto em "README.md" não divide cláusula; empréstimos não mudam o idioma; termos de ação em inglês só em `en`; nenhum termo do vocabulário contém separador; `no` em mensagem `mixed` seguido de termo → `mixed-language` (T34, K2) |
| V07 | Construção do plano | Orchestrator | Invariante passos = agentes; um passo do developer com `implement` + `fix`; consolidação com ≥ 3 agentes e sem ela com `coordination` excluída; dependências só para a fase anterior não vazia; revisor ≠ implementador; revisão de segurança com termo sensível negado; DAG e `validateTaskHierarchy` |
| V08 | Limites do plano e desempenho | Orchestrator, Event Store | 5 agentes aceitos (E14); 6 ou mais → `plan-too-large`, sem tarefa, evento ou plano parcial (E15, T38); desempenho do `fork()` com o Event Store cheio (10 000 eventos), com limite fixado antes de qualquer rota POST |
| V09 | Atomicidade | Unit of Work e armazenamentos | Falha injetada em cada estágio, na validação cruzada, em cada publicação e na restauração; depois de cada falha, entradas, sequências, tracker, `seq`, totais e índices iguais aos de antes; nenhum evento SSE nem assinante chamado; nova tentativa com a mesma chave produz o resultado completo uma única vez; falha na restauração → falha fechada do chat (rotas de chat 503, preexistentes normais); teste estático de ausência de `await` entre as etapas 9 e 11 da seção 4.3; duas requisições simultâneas com a mesma chave → uma executa, a outra recebe a resposta gravada; `rev` alterado por injeção → `409 concurrent-change` |
| V10 | Ordem de processamento | Chat Service | Cada etapa da seção 4.3 com a falha esperada e a garantia de que a etapa seguinte não roda (ex.: 429 sem leitura de corpo; 428 antes de 404; 404 antes de 422) |
| V11 | Tokens e escopos | runtime, Publisher | Token de leitura em qualquer rota de chat → 403; Publisher (token de leitura) não lê conversas; stream com token de leitura nunca recebe `chat.message`; tokens iguais na configuração → falha na inicialização; Publisher recusa iniciar com `AGENTES_RUNTIME_WRITE_TOKEN` no ambiente (K10, se aprovado em H2) |
| V12 | Isolamento | Conversation Manager, Task Manager | ID inválido; conversa inexistente; tarefa de outra conversa → 404 idêntico; mensagens e planos de outra conversa inacessíveis; cursor de outra conversa → 400; referência cruzada recusada no estágio; SSE aplicado só na conversa certa |
| V13 | Cancelamento | Task Manager, Unit of Work | Lote completo ou nada; ordem da seção 9.2; `If-Match` ausente → 428 (inclusive em tarefa cancelada e de outra conversa); malformado ou fraco → 400; outra conversa → 404, nunca 200; mesma chave sem novos eventos; mesma chave com `If-Match` diferente → 422; nova chave sobre tarefa cancelada → 200 sem eventos; divergente em `planned` → 412; estado inválido → 409; filha divergente → 503; invariante da projeção |
| V14 | Task Manager | Task Manager, Event Engine | Eventos validam no contrato 1.0 (`created_at` em todas as versões, `ended_at` em `cancelled`, campos obrigatórios de `assignment`); `source` de planejamento; sem `actor_agent_id`; versões sequenciais; `planned → queued`/`running` → `invalid-transition`; nenhum agente muda de `status` (R8) |
| V15 | Capacidade e idempotência | armazenamentos, IdempotencyStore | Cada limite → 503 sem gravação parcial nem remoção; invariante 60 × 15 ≤ 1 000; chave expirada tratada como nova; só respostas 2xx gravadas |
| V16 | Rate limiting | RateLimiter | Cada balde (mensagens 10/min com rajada 5, conversas 20/h, cancelamentos 30/min, teto 60/min) aceita o limite e recusa o seguinte com `429` + `Retry-After` inteiro; requisição sem token válido não consome balde (etapa 3 antes da 4); repetição idempotente consome; balde recarrega com relógio injetado; `rateLimited` do status 2.0 conta as recusas |
| V17 | HTTP | servidor HTTP | Chat **desligado** → caminhos de chat com as respostas atuais de caminho inexistente (POST 405, GET sem token 401, GET com token 404, preflight de POST 403; K1) e rotas preexistentes idênticas; `models.test.ts:296-298` continua passando também com o chat ligado; os testes atuais de 405 e de corpo recusado (`server.test.ts:93`, `status.test.ts:28`) continuam valendo para as rotas preexistentes; 401; 403 `write-forbidden`; `Content-Type`, `Idempotency-Key` ou `If-Match` repetidos → `400 duplicate-header` (K8); 415; 413; 400; título com 120 pontos de código aceito e 121 recusado; texto com 4 000 aceito e 4 001 recusado; 200 linhas aceitas e 201 recusadas; regressão completa de `server.test.ts` |
| V18 | Paginação | Chat Service | Nas quatro listagens: `limit` 1 e máximo aceitos; 0, máximo + 1, negativo, decimal e não numérico → 400; padrões; cursor de outra rota, conversa ou `state`, adulterado, malformado, longo ou anterior à reinicialização → 400; ordem estável sem repetição nem perda |
| V19 | Proxy | `proxyGuard.ts`, `vite.config.ts` | Chat só nas rotas da lista; POST sem `Origin` ou com `Origin` diferente, `Sec-Fetch-Site: cross-site` ou ausente, sem o cabeçalho próprio ou com `text/plain` → 403; `Origin` igual a `http://<Host forjado>` recusada nas rotas de chat (K9); variações de caixa e prefixo; token de escrita só nas rotas de chat e no stream, nunca no navegador; `check-bundle` procura nome e valor do token de escrita; erro de proxy não registra a URL (K11); caminhos não canônicos (`//`, `\`) e IDs malformados recusados (B-1); stream com o token de escrita só na origem fixa (M-1); `Authorization` do cliente descartado. **[IMPL]** em `test/proxyGuard.test.ts` (9) e `test/chatProxy.test.ts` (Vite real + runtime real) |
| V20 | SSE | servidor HTTP, dashboard | Novos eventos só após publicação integral e só para streams com token de escrita; payloads iguais aos DTOs REST; cliente do Bloco 4 ignora os novos nomes; reconexão recupera histórico por REST; evento malformado encerra a tentativa (C2-02) |
| V21 | Publisher (D6/D7/Q2) | `apps/publisher` | Falha fechada com status 2.0 e com qualquer evento `agentes://runtime/planning`, com a mensagem da seção 12.2; snapshot gerado com chat desligado idêntico ao atual; varredura sem texto, títulos, IDs de conversa ou contagens de planejamento |
| V22 | Prévia (R14) | Orchestrator, Permission Engine | `previewOnly: true` e `executable: false` sempre; leitura sem consulta ao motor (`engineRule: null`); escrita com a regra real do motor; teste estático de importação; nenhuma rota aceita prévia como entrada |
| V23 | Dashboard | `apps/dashboard` | Provider valida pelo contrato; envio idempotente e repetição segura após falha de rede; texto puro (`<script>` literal); restrições e exclusões exibidas; DEMO com selo e sem persistência; PUBLICADO sem campo de envio; reinicialização detectada; aceitação do 2.0 antes do flag; destaque "proposto" sem alterar animações; testes atuais de layout e enquadramento da cena continuam verdes; acessibilidade; inspeção visual em desktop, tablet e celular; **[IMPL]**: `test/chat.test.ts` (23), `test/chatUi.test.ts` (2, renderização), `test/chatProxy.test.ts` (provedor LOCAL contra runtime e proxy reais), `test/checkBundle.test.ts`; inspeção visual em 1440×900, 820×1180 e 390×844 (Edge headless via DevTools Protocol, sem dependência nova): 5 itens de navegação sem corte, sem rolagem horizontal, sem erro de console |
| V24 | Regressão dos Blocos 1–4 | todos | Os mesmos comandos do CI (`deploy.yml`) passam sem alteração de resultado em cada passo da seção 15.1: testes de `scripts/`, paridade dos adaptadores, typecheck dos pacotes, runtime, Publisher, dashboard, builds DEMO e PUBLICADO com `check-bundle` |

## 15. Implementação

### 15.1 Sequência incremental (5A)

Cada passo termina com testes, typecheck e build verdes, sem regressão nos testes atuais.

1. **Base e decisões:** resolver H3 e H5; autorizar a atualização de `docs/roadmap.md`, `docs/project-map.md`, `README.md` e ADRs 0001/0002 (seção 16.3).
2. **Contratos** (H4): `chat.ts`; status 2.0 com `SECURITY_POSTURE_V2`, sem emissor; `SSE_EVENT_NAMES` com os novos nomes e o teste correspondente; `VersionTracker.fork()` com cópia de cada estado de agregado (K7, V03). Sem runtime nem dashboard. Pode ser dividido em 2a (`fork()`, sem mudança de contrato público) e 2b (`chat.ts`, status 2.0, nomes SSE).
3. **Dashboard aceita status 2.0** (só observabilidade: parser, painel de saúde, textos do modo LOCAL). Condição para que qualquer emissor de 2.0 exista.
4. **Orquestrador puro** `packages/orchestrator` (depois de H1): vocabulário, normalização, cláusulas e polaridade, roteamento, construção do plano, respostas + testes de tabela (E1–E19, T01–T42).
5. **Núcleo do runtime sem HTTP:** `stageBatch`/`publishStaged`/`notifyPublished` no Event Store, `ConversationStore`, `PlanRepository`, `IdempotencyStore`, Unit of Work, Task Manager restrito, rate limiter + testes de falha por etapa, isolamento, cancelamento e desempenho (V08: limite do `fork()` medido e fixado aqui; sem ele, nada de rota POST).
6. **Revisão de segurança do desenho (Q4):** subagentes isolados + revisão humana; nenhum crítico ou alto aberto; aceite humano. **Portão obrigatório antes de qualquer rota de chat.**
7. **Rotas HTTP** atrás de `AGENTES_RUNTIME_CHAT_ENABLED` (padrão desligado), token de escrita (H4), eventos SSE, status 2.0 com chat ativo + testes; Publisher em falha fechada explícita. Rotas POST só depois de H2.
8. **Guarda do proxy** para a lista fechada do chat + testes no estilo S2-01; reforços K9–K11 conforme a decisão H2.
9. **Dashboard:** `ChatProvider` (LOCAL, DEMO, PUBLICADO indisponível), tela Conversas, cartão do plano, inspetor, destaque 3D + testes + inspeção visual. O chat DEMO só entra no artefato do Pages depois de H6.
10. **Revisões independentes de código e de segurança** da 5A completa; correções; documentação (README, project-map, roadmap, risk assessment, observability-contracts).
11. **5B [BLOQ]:** só depois dos bloqueadores da seção 12.4 e de ADR própria de execução.

### 15.2 Critérios de aceite da 5A

- Mensagem válida gera, de forma determinística, plano com principal, auxiliares, passos (`kind`, `phase`, `role`, `dependsOn`), justificativa, restrições, exclusões e prévia; ou `clarification` quando ambígua, quando uma negação ou exceção não é interpretável ou quando o plano excede o limite.
- Os casos E1–E19 e T01–T42 (com variações) produzem exatamente o resultado especificado, inclusive `reason`; nenhuma negação inclui o que foi negado; nenhum termo sensível, em qualquer polaridade, retira a revisão de segurança de um plano `change`; nenhuma menção negativa, restritiva ou de tópico gera `forbidden`.
- Nenhum agente muda de `status`; nenhuma ação é executada; toda transição de execução é recusada; a prévia é sempre `executable: false` e nunca é aceita como entrada.
- Falha em qualquer etapa da Unit of Work não deixa evento, mensagem, plano, tarefa ou chave de idempotência gravados nem notificados; as quatro condições da seção 4.2 são verificadas por teste.
- Cancelamento atômico, idempotente e na ordem da seção 9.2; invariante da projeção válida em todos os testes.
- Toda mensagem, tarefa e plano pertence a uma conversa válida; acesso cruzado responde como inexistente.
- Capacidade esgotada responde 503 com o código do armazenamento; nada é descartado silenciosamente; invariante de idempotência válido; reinicialização detectada e informada.
- Chat desligado → runtime, status 1.0, Publisher e snapshot público iguais aos atuais. Chat ligado → status 2.0, dashboard funcional e Publisher em falha fechada. `SECURITY_POSTURE` 1.0 e snapshot público inalterados. Nenhum dado de planejamento, item ou contagem no snapshot público.
- Texto de conversa nunca aparece no Event Store, em `/api/status`, em logs, no snapshot público nem para o token de leitura.
- Rotas de chat só existem com o chat ativado, exigem o token de escrita, seguem a ordem da seção 4.3 e são inalcançáveis por outras páginas via proxy; H2 aceito antes de qualquer POST.
- Bloqueios da seção 12.3 intactos; todos os testes atuais continuam passando; revisões independentes sem achados críticos ou altos abertos, com aceite humano.

## 16. Arquivos

### 16.1 Existentes que provavelmente mudarão

| Arquivo | Mudança | Observação |
|---|---|---|
| `packages/contracts/src/index.ts` | exportar `chat.ts`, status 2.0 e `fork()` | governança |
| `packages/contracts/src/status.ts` | tipo e parser do status 2.0 e `SECURITY_POSTURE_V2`; **1.0, `SECURITY_POSTURE` e `parseSecurityPosture` inalterados** | governança; reutilizado pelo snapshot público |
| `packages/contracts/src/api.ts` | `SSE_EVENT_NAMES` com `chat.message` e `task.updated` | governança |
| `packages/contracts/src/versionTracker.ts` | `fork()`; eventos registrados congelados | governança; seção 4.2 |
| `scripts/contracts-package.test.mjs` | nomes SSE (linha 148) | teste de contrato |
| `scripts/observability-contracts.test.mjs` | status 2.0; snapshot recusa postura 2.0 | teste de contrato |
| `apps/runtime/src/events/eventStore.ts` | `stageBatch`/`publishStaged`/`notifyPublished`; `append` atual permanece | seção 4.2 |
| `apps/runtime/src/http/server.ts` | rotas de chat em lista fechada atrás do flag, ordem da seção 4.3, leitura de corpo limitada, dois tokens, eventos SSE por token, status 2.0 | superfície de ataque |
| `apps/runtime/src/config.ts` | `AGENTES_RUNTIME_WRITE_TOKEN`, `AGENTES_RUNTIME_CHAT_ENABLED`, limites | governança |
| `apps/runtime/src/app.ts` | montar os novos componentes só com o flag | listado em A-M3 |
| `apps/runtime/test/server.test.ts`, `apps/runtime/test/status.test.ts` | testes atuais de 405/corpo restritos às rotas preexistentes; novos casos | regressão |
| `apps/publisher/src/collect.ts` | falha fechada explícita com status ≠ 1.0 ou eventos de planejamento | seção 12.2 |
| `apps/dashboard/proxyGuard.ts`, `vite.config.ts` | chat em lista fechada (a guarda passa a receber o caminho); `Origin` obrigatória em POST; escolha do token por rota; K9 e K11 | **[IMPL]** passo 8 |
| `apps/dashboard/test/observability.test.ts` (361-373), `apps/dashboard/test/proxy.test.ts` | a guarda hoje recusa todo POST (`:369`); passa a recusar POST fora da lista fechada | regressão (K15) |
| `apps/publisher/src/config.ts` | recusar iniciar com `AGENTES_RUNTIME_WRITE_TOKEN` no ambiente (K10, se aprovado) | |
| `apps/runtime/test/models.test.ts` (296-298) | **sem mudança**: `/api/chat` não é rota de chat; o teste continua valendo com o chat ligado | regressão (K15) |
| `apps/dashboard/scripts/check-bundle.mjs` | procurar o token de escrita | |
| `apps/dashboard/src/services/observability/*` (`RuntimeAgentProvider.ts`, `health.ts`, `types.ts`) | aceitar status 1.0 e 2.0 | passo 3 da seção 15.1 |
| `apps/dashboard/src/App.tsx`, `mocks/dashboard.ts`, `types/dashboard.ts` | item de navegação "Conversas" | |
| `apps/dashboard/src/features/virtual-office/VirtualOffice.tsx`, `VirtualOfficeScene.tsx`, `OfficeRoom.tsx` | "Tarefas deste agente"; textos do modo LOCAL; destaque "proposto" como propriedade nova | sem alterar animações |
| `apps/dashboard/src/features/observability/RuntimeHealthPanel.tsx` | rótulo de `planning-write-api` e bloco `chat` | |
| `.github/workflows/deploy.yml` | testes do novo pacote | escopo do devops |
| `docs/roadmap.md`, `docs/project-map.md`, `README.md`, `docs/dashboard-risk-assessment.md`, `docs/observability-contracts.md`, ADRs 0001 e 0002 | estado real | seção 16.3 |

**Sem mudança:** `packages/contracts/src/publicSnapshot.ts`, `packages/contracts/src/events.ts`, `apps/runtime/src/permissions/**`, `apps/runtime/src/models/**`, `packages/agent-catalog/**`, `AgentCharacter.tsx`.

### 16.2 Novos (propostos)

`packages/contracts/src/chat.ts`; `packages/orchestrator/{package.json,tsconfig.json,src/{index,rules,normalize,clauses,route,plan,replies}.ts}`; `packages/orchestrator/test/{route,negation,plan,matrix}.test.ts`; `apps/runtime/src/chat/{conversationStore,messages,idempotency,rateLimit,chatRoutes}.ts`; `apps/runtime/src/tasks/{taskManager,transitions,eventEngine,planRepository}.ts`; `apps/runtime/src/storage/unitOfWork.ts`; `apps/runtime/test/{chat,tasks,orchestration,unitOfWork,isolation}.test.ts`; `scripts/chat-contract.test.mjs`; `apps/publisher/test/chat-guard.test.ts`; `apps/dashboard/src/services/chat/{ChatProvider,RuntimeChatProvider,DemoChatProvider,UnavailableChatProvider}.ts`; `apps/dashboard/src/features/chat/{ConversationsPanel,ConversationThread,PlanCard,Composer}.tsx` + CSS; `apps/dashboard/test/chat.test.ts`.

### 16.3 Proposta de correção documental (não aplicada; requer autorização separada)

- `docs/roadmap.md`:
  - trocar "Cena 3D com os nove agentes — Pendente (a cena exibe quatro estações)" por "Cena 3D com os nove agentes — implementada; verificada pelo implementador em navegador headless (DEMO, LOCAL, PUBLICADO; desktop, tablet, celular); inspeção humana pendente";
  - substituir "Bloco 5 — execução de tarefas e ferramentas | Bloqueado" por duas linhas: "Bloco 5A — conversas, mensagens, planejamento e orquestração determinística | Especificado (ADR 0003 rev. 5; D1–D8 e Q1–Q4 registradas; pendências H1–H5); não iniciado" e "Bloco 5B — aprovação e execução | Bloqueado por A-M3, R-01, R-02, R-03 e autorização por tarefa".
- `docs/project-map.md`: acrescentar `docs/architecture/adr-0003-bloco-5-chat-orquestrador.md` — "Especificação do Bloco 5 (chat, Task Manager, orquestrador) | Proposta com aprovação condicionada; não implementado".
- `README.md`: linhas 19 e 138 (a cena 3D já exibe os nove agentes; a linha 19 ainda diz "somente quatro agentes", K18), 24 e 274 (Bloco 5 dividido em 5A/5B).
- ADR 0001: tabela de blocos (Bloco 5 dividido). ADR 0002, linha 182: eventos de planejamento da 5A não dependem de A-M3/R-01–R-03; eventos de execução continuam dependendo.

**Situação em 2026-12-17 (conferida nos arquivos):** proposta **aplicada integralmente**.
- No passo 10 da 5A foram aplicados: `docs/roadmap.md` (linhas da cena 3D, 5A e 5B), `docs/project-map.md` (entrada da ADR 0003), `README.md` (linha 19 sem "quatro agentes"; linha 138; 5A/5B separados na tabela) e a tabela de blocos da ADR 0001.
- Faltava a ADR 0002, seção "Consequências", que ainda dizia que a 5A estava "ainda não implementado". Na correção documental D1–D4 (`3da40c8`), esse item ficou registrado como pendente, porque a ADR 0002 estava fora daquele escopo.
- A correção foi concluída com autorização própria no commit `9ced4d4`: o texto anterior foi preservado e a nota nova registra a 5A implementada e a falha fechada do Publisher.

## 17. Riscos abertos

| Risco | Situação |
|---|---|
| A-M3, R-01, R-02, R-03 | Abertos; bloqueiam a 5B e qualquer envio de conteúdo a provedores |
| R-05 (conexões ociosas), R-06 (catálogo: corrida e hardlinks) | R-05 mitigado em 2026-12-16 (seção 13.5); R-06 aberto (baixo). Histórico: a 5A não amplia R-06; R-05 volta a importar com corpo em POST e deve ser reavaliado na revisão do passo 6. Detalhe técnico (revisão 6): os ~30 s vêm do intervalo padrão do Node (`connectionsCheckingInterval` = 30 s) em que `headersTimeout` (10 s) e `requestTimeout` (15 s) são verificados (`server.ts:125`); um processo local sem token pode ocupar as 128 vagas (`maxConnections`) renovando conexões, sem ler dados, e sem consumir baldes de rate limit (a autenticação vem antes). Opção a avaliar no passo 6: intervalo menor (ex.: 2–5 s). Decisão humana anterior: "avaliado, sem mudança" (ADR 0001) |
| Processos locais via proxy (M8) | Não resolvível no modelo de máquina única; **aceito formalmente em 2026-12-14 (H2, opção A)**, com os reforços K9–K11 implementados no passo 8 (seção 5.5). Continua: um processo local pelo proxy também pode esgotar os baldes globais de escrita e a capacidade (negação de serviço do chat, sem leitura de arquivos nem execução). Antes de H2: aceitação formal pendente |
| Token de escrita herdado (K10) | Publisher ou outros processos iniciados no mesmo shell recebem o token. **Mitigado**: o Publisher falha fechado se `AGENTES_RUNTIME_WRITE_TOKEN` existir no ambiente dele, mesmo vazio (`apps/publisher/src/config.ts:77`). Outros processos do mesmo shell continuam podendo herdar o token (mesmo limite de M8). Antes: proposta |
| Chat DEMO no Pages (K12) | **Decidido** (H6, 2026-12-14): chat DEMO só local (`npm run dev`); nenhum build inclui provedor de chat e o Pages não mostra "Conversas"; a premissa "site sem ações" da aceitação do clickjacking continua valendo. Antes: pendente H6 |
| Nova superfície de escrita | Mitigada por flag desligado, token de escrita como escopo do chat, guarda do proxy, ordem de processamento, limites e revisão obrigatória antes das rotas |
| Roteamento por vocabulário | Cobre os padrões das seções 7.5 e 7.9; fora deles, `clarification`. Falsos positivos conservadores aceitos: "sem pressa" → `clarification`; em mensagem `en`, "deploy" usado como substantivo → `forbidden`; `no` + termo em mensagem mista → `clarification`. Nenhum deles cria tarefa. Risco residual: padrão não previsto gerar plano mais amplo que o desejado (mitigação: o plano mostra termos, restrições e exclusões e nada é executado). Revisão 6: lacunas K4 (CI sem revisão de segurança quando o verbo é `implementar`/`corrigir`), K5 (negação de verbo desconhecido vira exclusão) e K6, pendentes em H1. **Decididas em H1 (2026-12-14; seção 13.4)**; limitações restantes de vocabulário (L-7) na seção 13.5 |
| Atomicidade em memória | Segura apenas sob as quatro condições da seção 4.2 e com `fork()` copiando cada estado de agregado (K7). Custo **medido** (V08, `apps/runtime/test/forkBenchmark.test.ts`): mediana ~4 ms com o Event Store cheio; limite fixado em mediana ≤ 50 ms. Antes: custo não medido [HIP] |
| Base não versionada (A6) | **Resolvido** (H3): consolidação Git G1–G4 e proteção da `main` G6, Política A, ativa desde 2026-12-14 (`docs/roadmap.md`). Situação registrada na revisão 6: 56 entradas fora de commit; ADRs 0002/0003 não rastreadas; `main` sem proteção nem verificação em PR (`dashboard-risk-assessment.md` §8.7) |
| Perda de histórico ao reiniciar | Aceita na 5A (D8, Q1), sempre explícita |
| Revisões humanas pendentes dos Blocos 1–4 | Continuam pendentes; a 5A não as substitui |

## 18. Rastreabilidade das auditorias

### 18.1 Revisão 5

Fontes: auditoria arquitetural e auditoria complementar de 2026-11-26, por leitura de código e documentos, **sem execução de testes**. "Resolvido na ADR" significa resolvido no desenho; nada está implementado.

| ID | Achado | Evidência | Disposição |
|---|---|---|---|
| A1 | Algoritmo de construção do plano ausente; limite de 6 passos inalcançável | ADR rev. 4 | Resolvido na ADR: seção 7.6; limite único de 5 agentes (7.7) |
| A2 | Negações com verbos de omissão invertiam o pedido | ADR rev. 4, 7.4 | Resolvido na ADR: verbos de omissão e regra 1 (7.4); T07, T08 |
| A3 | Termo sensível negado retirava a revisão de segurança | ADR rev. 4, 7.6 | Resolvido na ADR: 7.6, item 4; T09 |
| A4 | Vocabulário de publicação incompleto frente a `PUBLISH_OPERATIONS` | `engine.ts:27` | Resolvido na ADR: linha `publish` (7.2); T23–T26 |
| A5 | Unit of Work inviável com `VersionTracker` e `append` atuais; arquivos de governança fora da 16.1 | `versionTracker.ts:61-107`, `eventStore.ts:81-87`, `api.ts:24`, `contracts-package.test.mjs:148` | Resolvido na ADR: seção 4.2 (`fork()`, estágio/publicação) e 16.1 |
| A6 | Base não versionada | `git status` (56 entradas) | **Pendente** (H3) |
| M1 | `analysis` global gerava `read-only` | ADR rev. 4 | Resolvido na ADR: modos por intenção (7.3, item 8); T14 |
| M2 | Escopo de negação atravessava "e" + verbo | ADR rev. 4 | Resolvido na ADR: divisão por "e" (7.3, item 2); T10, T11 |
| M3 | Verbos genéricos escolhiam o developer para artefatos | ADR rev. 4; `AI-AGENT-POLICY.md` §2.7–2.8 | Resolvido na ADR: verbos genéricos com objeto (7.2); T18–T21 |
| M4 | Lacunas de formas, substantivos de ação e marcadores em inglês; `menos` neutro | ADR rev. 4 | Resolvido na ADR: 7.2, 7.4; T02–T04, T12, T29, T30 |
| M5 | Empréstimos tornavam a mensagem `mixed` | ADR rev. 4 | Resolvido na ADR: empréstimos não contam; ações em inglês só em `en`; T35 |
| M6 | Prévia `governance-path` inalcançável; leitura `allowed: true` | `engine.ts:139-157` | Resolvido na ADR: seção 8 (`executable: false`, leitura sem consulta) |
| M7 | Token de leitura lia conversas (Publisher) | `config.ts` (token único), ADR rev. 4 | Resolvido na ADR: R15, seção 5.5 |
| M8 | Processos locais escrevem pelo proxy | `proxyGuard.ts`, ADR 0002 | **Pendente** (H2); risco documentado (5.5) |
| M9 | ADR afirmava validação de `Origin` no runtime pelo proxy | `vite.config.ts:79`; ADR 0002 (S-03) | Resolvido na ADR: 4.1, 4.3, 12.1 |
| M10 | Status 2.0 antes de o dashboard aceitá-lo | `RuntimeAgentProvider.ts:160` | Resolvido na ADR: passo 3 da seção 15.1 |
| M11 | `writeScope` do QA fora da localização dos testes | `agents.json:89-97` | Registrado como bloqueador da 5B (12.4); sem efeito na 5A |
| M12 | Idempotência esgotava em ~17 min | ADR rev. 4, 5.4 | Resolvido na ADR: validade 15 min e invariante (5.4) |
| M13 | Ordem de processamento só para o cancelamento | ADR rev. 4 | Resolvido na ADR: seção 4.3 |
| M14 | Tokenização antes da segmentação | ADR rev. 4, 7.3 | Resolvido na ADR: ordem da 7.3 |
| M15 | Pedidos de análise sem intenção; architect quase inalcançável | ADR rev. 4 | Resolvido na ADR: verbos de análise, "revisar arquitetura"; T15–T17 |
| B1 | Consolidação citava `coordinator[0]` | `agents.json` | Resolvido na ADR: `coordinator[2]` |
| B2 | Unidade de caracteres e caracteres de formato | ADR rev. 4 | Resolvido na ADR: 5.4, 7.3; T36 |
| B3 | `actor_agent_id`, `created_at` dos eventos | `event-contract.md` §7.1; `health.ts:51` | Resolvido na ADR: R5, 6.1 |
| B4 | `MessageDto.taskId` ambíguo | ADR rev. 4 | Resolvido na ADR: 5.2 |
| B5 | Contagem para consolidação | ADR rev. 4 | Resolvido na ADR: 7.6, item 6 |
| B6 | SSE de conversa desconhecida descartado | ADR rev. 4 | Resolvido na ADR: 6.3 |
| B7 | "sem" em expressões fixas | ADR rev. 4 | Mantido como falso positivo conservador (17); T13 |
| B8 | Rate limit "por token" | ADR rev. 4 | Resolvido na ADR: baldes globais (5.4) |
| B9 | Status 2.0 sem contadores | ADR rev. 4 | Resolvido na ADR: 12.2 |
| B10 | Documentos externos desatualizados | `README.md:24,138`, `roadmap.md:26,29`, ADR 0002:182 | **Pendente**: proposta em 16.3, sem autorização |
| B11 | Formato de `rulesVersion` e respostas | ADR rev. 4 | Parcial: `rulesVersion` inteiro (7.2); textos de resposta ficam para a implementação, sem conteúdo do usuário além do eco controlado |
| N1 | `publicSnapshot.ts` reutiliza a postura de `status.ts` | `publicSnapshot.ts:22,127-132` | Resolvido na ADR: R16, 12.2 |
| N2 | Testes atuais que fixam comportamento a mudar | `contracts-package.test.mjs:148`, `server.test.ts:93`, `status.test.ts:28` | Resolvido na ADR: 14 e 16.1 |
| N3 | Inspetor usa `actor_agent_id` | `health.ts:51`, `VirtualOffice.tsx:76-79` | Resolvido na ADR: R5, seção 10 |
| N4 | Ausência de exclusão frente a `SECURITY-BASELINE.md` §3.4 | baseline | Resolvido na ADR: exceção registrada em Q1 |
| N5 | Token de escrita sem expiração frente a §3.2 | baseline | Registrado como limite (5.5) |
| N6 | Runtime sem política de logs para a falha fechada | baseline §3.11; o runtime só registra a mensagem de inicialização e erros de configuração (`main.ts`) | Resolvido na ADR: 4.2, 12.1 |
| N7 | Textos do modo LOCAL afirmam "somente leitura" | `VirtualOffice.tsx:30-34` | Resolvido na ADR: seção 10 |
| N8 | `main` sem proteção nem verificação em PR | `dashboard-risk-assessment.md` §8.7 | Pendente fora desta ADR; reforça A6 |
| N9 | Clickjacking no Pages aceito só porque o site não tem ações | `dashboard-risk-assessment.md` §5, §8.6 | **Parcial** (revisão 6): R10 mantém PUBLICADO sem chat, mas o artefato do Pages é o DEMO, que teria chat por D4 (K12; pendente H6) |

Descartado: nenhum achado da auditoria anterior se mostrou falso; M9 foi reformulado (a validação de `Origin` no runtime existe para clientes diretos e falta só no caminho do proxy).

**Atualização de 2026-12-17 (só documental; a coluna "Disposição" acima fica como registro da revisão 5):**
- **A6:** resolvido por H3 (G1–G4; seção 13.4).
- **M8:** aceito formalmente em H2 (opção A), com K9–K11 implementados no passo 8.
- **B10:** resolvido; a proposta da seção 16.3 foi aplicada integralmente. O último item, a seção "Consequências" da ADR 0002, foi corrigido em `9ced4d4`. Na correção D1–D4 (`3da40c8`), ele havia sido registrado como pendente.
- **N8:** resolvido; a `main` está protegida (Política A, G6) desde 2026-12-14, com os checks `verify-and-build` e `scope-checker-tests` obrigatórios em PR.
- **N9:** resolvido por H6; chat DEMO só local e nenhum build com chat.

### 18.2 Revisão 6 (2026-11-27)

Fonte: auditoria final antes da 5A, por leitura integral desta ADR e do código, com execução local dos mesmos testes e builds do CI (resultados no relatório `adr-0003-revisao-tecnica.md`). Feita pelo mesmo modelo que escreveu as revisões anteriores: **não é revisão independente** e não substitui H5. "Corrigido na ADR" significa corrigido no texto; nada está implementado.

| ID | Gravidade | Achado | Evidência | Disposição |
|---|---|---|---|---|
| K1 | Alta (contrato) | Com o chat desligado, a ADR dizia que as rotas de chat respondem 404 "como qualquer rota inexistente", e a etapa 2 da 4.3 punha o 404 antes da autenticação; hoje um caminho inexistente responde 405 a POST (antes da autenticação), 401 sem token e 404 só com token, o que contradiz R11 | `server.ts:270,278,290-292,312`; `models.test.ts:296-298` | Corrigido na ADR: 4.3, 5 e V17 |
| K2 | Média | Ordem da 7.3 circular (segmentação e `no` neutro dependem do idioma, calculado depois); `no` removido em `mixed` torna T34 inalcançável | 7.3 itens 2, 4, 5; 7.4; T34 | Nota na 7.3; **pendente H1** |
| K3 | Média | Modo de intenção de mudança pontuada só por tópicos não definido | 7.3 item 8 | Nota na 7.3; **pendente H1** |
| K4 | Média (Alta na 5B) | Pedido de mudança em workflow com `implementar`/`corrigir` não gera passo `ci` nem revisão de segurança (§2.7); "Corrija o README" vai ao developer | 7.2, 7.6 item 4; `AI-AGENT-POLICY.md` §2.7 | Nota na 7.6; **pendente H1** |
| K5 | Média | Negação com verbo fora do vocabulário ("sem quebrar os testes") vira exclusão e restrição opostas ao pedido | 7.4 regra 3 | Nota na 7.6; **pendente H1** (opção (a) muda T09) |
| K6 | Baixa | Aviso "revisão de toda mudança" não corresponde ao algoritmo (documentação sem revisão) | 7.4, 7.6 item 4; T18, E14; `AGENTS.md` | Nota na 7.6; **pendente H1** |
| K7 | Média | `fork()` especificado como cópia de índices; o estado de agregado é mutável e compartilhado, e a cópia rasa vazaria registros para o tracker publicado | `versionTracker.ts:55-59,86-102` | Corrigido na ADR: 4.2, V03, passo 2 |
| K8 | Baixa | `Content-Type`, `Idempotency-Key` e `If-Match` repetidos não recusados (Node descarta ou junta) | `server.ts:73` | Corrigido na ADR: 4.3 etapa 5, V17 |
| K9 | Média | Guarda do proxy deriva a origem esperada do `Host` recebido; contra DNS rebinding depende do `hostCheck` do Vite (confirmado entre guarda e proxy no Vite 6.4.5) | `proxyGuard.ts`; `vite.config.ts`; Vite `dep-CkSfqg8D.js:39000-39019` | **Implementado no passo 8**: `Host`/`Origin` fixos nas rotas de chat e no stream com eventos de chat; `Sec-Fetch-Site` obrigatório em POST (V19) |
| K10 | Média | Publisher herda o ambiente do shell; o token de escrita pode estar no processo dele (D3) | `apps/publisher/src/config.ts:73`; `cli.ts:21,43` | **Implementado** (`apps/publisher/src/config.ts:77`; falha fechada se a variável existir) |
| K11 | Baixa | Erro de proxy do Vite registra a URL (IDs de conversa) | Vite `dep-CkSfqg8D.js:35041-35058` | **Implementado no passo 8** (`withRedactedProxyErrors` aplicado em `config.logger`; teste integrado) |
| K12 | Média (premissa de risco aceito) | O artefato do Pages é o DEMO; com D4 o chat DEMO fica no site público, que não tem proteção contra enquadramento | `deploy.yml` ("Verify bundle (DEMO, the published artifact)"); `README.md:19`; `vite.config.ts:134-140` | Registrado em 12.1, 17; N9 reaberto como parcial; **nova pendência H6** |
| K13 | Baixa | R1–R17 e R-01–R-06 confundíveis | seções 2 e 12.3 | Corrigido na ADR: nota na legenda |
| K14 | Baixa | 7.3 item 10 citava "Revise o código" como T33 (T33 é em inglês) | 7.3, 7.9 | Corrigido na ADR |
| K15 | Baixa | 16.1 não listava testes que fixam o comportamento a mudar (guarda recusa POST) nem o teste que deve continuar valendo com o chat ligado | `observability.test.ts:361-373`; `models.test.ts:296-298` | Corrigido na ADR: 16.1 |
| K16 | Média (testes) | Plano de testes sem identificadores, sem critério de aprovação comum e sem casos de rate limiting e de regressão dos Blocos 1–4 | seção 14 | Corrigido na ADR: V01–V24, critério comum, V16, V24 |
| K17 | Info | R-05: a causa dos ~30 s (intervalo de verificação do Node) e o consumo de vagas sem token não estavam descritos | `server.ts:125,130` | Registrado em 17 |
| K18 | Baixa | 16.3 omitia `README.md:19` e `:274`, também desatualizados | `README.md:19,24,138,274`; `roadmap.md:26,29` | Corrigido na proposta 16.3 (documentos externos **não** alterados) |
| K19 | Média (governança) | Arquivos sensíveis criados nos Blocos 3/4 e previstos na 5A fora de `GOVERNANCE_GLOBS` (além das lacunas A-M3) | `engine.ts:48-66`; seção 16.2 | Proposta no relatório (H4); **sem alteração** de permissões |

Verificado sem achado: as referências de linha das seções 1, 12.2 e 18.1 (`api.ts:24`, `publicSnapshot.ts:22,127-132`, `collect.ts:87`, `RuntimeAgentProvider.ts:160,220-225`, `health.ts:51`, `VirtualOffice.tsx:30-34,76-79,216-222`, `officeLayout.ts:37`, `vite.config.ts:79`, `engine.ts:27`, `eventStore.ts:81-87`, `contracts-package.test.mjs:148`, `server.test.ts:93`, `status.test.ts:28`); os IDs D1–D8, Q1–Q4, H1–H5, R1–R17, A1–A6, M1–M15, B1–B11, N1–N9, E1–E19 e T01–T42 são únicos; as referências T de 18.1 apontam para casos existentes; os 61 casos E/T foram conferidos à mão contra as regras 7.2–7.6 e são coerentes com elas, exceto T34, que depende de K2.

**Atualização de 2026-12-17 (só documental; a coluna "Disposição" acima fica como registro da revisão 6):**
- **K2–K6:** decididos em H1 (2026-12-14; seção 13.4: K2 e K3 como descritos, K4 opção (c), K5 opção (b), K6 opção (b)) e implementados no orquestrador com testes (passo 4).
- **K12:** decidido em H6; chat DEMO só local.
- **K19:** continua sem alteração; faz parte de A-M3, que segue adiado.
