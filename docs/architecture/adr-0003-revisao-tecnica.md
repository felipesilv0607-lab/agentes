# ADR 0003 — Relatório técnico da revisão 6 (auditoria antes da 5A)

**Data:** 2026-11-27. **Objeto:** `docs/architecture/adr-0003-bloco-5-chat-orquestrador.md` (lida integralmente) e o código que ela cita.
**Natureza:** auditoria feita pelo mesmo modelo que redigiu as revisões anteriores. **Não é revisão independente** e não substitui H5 nem Q4. Nenhuma decisão humana foi presumida.
**O que foi alterado:** somente a ADR 0003 (revisão 6) e este relatório. Código, testes, permissões, governança, README, roadmap e ADRs 0001/0002 **não** foram alterados.

## 1. Estado do repositório (verificado)

| Item | Valor |
|---|---|
| Branch / upstream | `feat/runtime-blocks-1-2` / `origin/feat/runtime-blocks-1-2` |
| HEAD | `d079d09129885314835b9c8611f02086ef7302e9` (igual à referência histórica) |
| `git status --short` | 56 entradas: 28 arquivos modificados e 28 entradas não rastreadas (pastas contadas como uma), totalizando 2370 inserções e 826 remoções nos rastreados |
| Não rastreados relevantes | ADRs 0002 e 0003, `apps/publisher/**`, `apps/runtime/src/models/**`, `apps/dashboard/proxyGuard.ts`, `apps/dashboard/test/**`, `packages/contracts/src/{publicSnapshot,status,strict}.ts`, componentes do redesign 3D, `docs/{model-gateway,observability-contracts,public-snapshots,roadmap}.md`, `scripts/observability-contracts.test.mjs` |
| Ignorados | `Apply-Agentes-*.ps1` (`.gitignore:29`), `dist/`, `*.tsbuildinfo` |
| PR #1 | Aberto, `MERGEABLE`, base `main`, head `d079d09`; CI do head: `verify-and-build` e `scope-checker-tests` com sucesso, `deploy` ignorado. **O CI nunca executou os Blocos 3 e 4**, que estão fora de commit |
| Node / Vite | Node 24.15.0; Vite 6.4.5 |

## 2. Testes executados (2026-11-27, Windows, local, sem rede)

| Comando | Aprovados | Falhas | Ignorados | Observação |
|---|---|---|---|---|
| `node --test` com os 7 arquivos de `scripts/` do CI | 120 / 122 | 0 | 2 | Ignorados: 2 testes de link simbólico de arquivo (sem privilégio no Windows; rodam no CI Linux) |
| `node --test scripts/agent-scope-check.test.mjs` | 59 / 59 | 0 | 0 | |
| `node scripts/generate-agent-adapters.mjs --check` | ok | — | — | 10 adaptadores idênticos ao catálogo |
| `tsc -p packages/contracts` e `-p packages/agent-catalog` | ok | 0 | — | |
| runtime: `npm run typecheck`; `npm test` | 88 / 88 | 0 | 0 | |
| publisher: `npm run typecheck`; `npm test` | 24 / 24 | 0 | 0 | |
| dashboard: `npm run typecheck`; `npm run typecheck:test`; `npm test` | 35 / 35 | 0 | 0 | Inclui integração com o runtime em processo e testes do proxy |
| Build DEMO (`vite build`, saída fora de `dist/`) + `check-bundle --mode demo` + CSP | ok | 0 | — | CSP presente, sem `unsafe-inline`/`unsafe-eval` |
| Build PUBLICADO (URL `.invalid`) + `check-bundle --mode published` | ok | 0 | — | |

**Não executados:** lint (não existe script de lint em nenhum `package.json`); `npm audit` (consulta o registro externo, fora do permitido nesta tarefa); `npm ci` (desnecessário: dependências presentes); CI remoto das mudanças locais (exige commit e push); inspeção visual; benchmark do `fork()` (o código ainda não existe).

## 3. Achados (K1–K19)

A tabela completa, com evidência e disposição, está na seção 18.2 da ADR. Resumo por estado:

- **Corrigidos no texto da ADR:** K1, K7, K8, K13, K14, K15, K16, K18 (K18 só na proposta 16.3; os documentos externos não foram alterados).
- **Registrados, com proposta, aguardando decisão humana:** K2–K6 (H1), K9–K11 (H2), K12 (H6, nova), K19 (H4).
- **Registrado como informação:** K17 (R-05).

Os achados de maior impacto:

- **K1 (contrato HTTP):** com o chat desligado, a ADR prometia 404 para as rotas de chat, mas o servidor atual responde 405 a POST em qualquer caminho inexistente, antes da autenticação, e o teste `models.test.ts:296-298` fixa isso. Implementar o texto antigo mudaria o comportamento com o flag desligado, contra R11.
- **K7 (Unit of Work):** um `fork()` raso compartilharia os `AggregateState` mutáveis entre a bifurcação e o tracker publicado; a restauração da Unit of Work deixaria de funcionar.
- **K4 (política):** um pedido de mudança em workflow escrito com `implementar` ou `corrigir` não aciona a revisão de segurança exigida por `AI-AGENT-POLICY.md` §2.7.

## 4. H1 — vocabulário v2: casos adicionais

Os 61 casos E1–E19 e T01–T42 foram conferidos à mão contra as regras 7.2–7.6 e são coerentes com elas; a única exceção é T34, que depende de K2. A tabela abaixo testa o vocabulário fora da matriz. "Resultado v2" é o que as regras atuais produzem; "Esperado conservador" é o que o princípio "na dúvida, esclarecimento" pediria. **Nada aqui está aprovado**: a tabela é material para a decisão H1.

| # | Expressão de entrada | Resultado v2 (intenção → agentes) | Esperado conservador | Justificativa |
|---|---|---|---|---|
| X1 | Implemente sem quebrar os testes. | `implement`; exclusão de `test` + `no-test-changes` → dev → cr | `clarification` (`ambiguous-negation`) ou `plan` sem exclusão | K5: a negação incide sobre "quebrar", não sobre alterar os testes |
| X2 | Implemente o workflow de CI. | `implement` + `ci-cd` só por tópicos (modo indefinido, K3). Em `analysis`: devops (análise) → dev → qa → cr → coord, **sem revisão de segurança** | devops (`ci`) → sec; ou `clarification` | K4 + §2.7: mudança de workflow exige revisão de segurança |
| X3 | Corrija o README. | `fix` → dev → qa → cr → coord, com aviso "pedido amplo" | doc (1 agente) | K4(b): o objeto é artefato de documentação |
| X4 | Corrija o layout da tela de login. | `fix` + `accessibility-ux` (2) + sensível → 6 agentes → `plan-too-large` | Igual (conservador), com sugestão clara de dividir | Falso positivo aceitável; mostra o custo do limite de 5 |
| X5 | Não implemente, apenas analise o código. | `conflicting-intents` | Igual | Conservador; o pedido seria de análise somente leitura |
| X6 | Refatore sem mudar o comportamento. | `ambiguous-negation` (regra 6) | Igual | Conservador |
| X7 | Fix o bug. | `mixed`: "fix" não é ação; `no-intent` | Igual | Empréstimo não vira ação em `mixed` |
| X8 | Revise o pull request e faça o merge. | Não divide antes de locução de `publish` → `forbidden` | Igual | Publicação afirmativa |
| X9 | Revert the commit. | `en`: "commit" é ação → `forbidden` | Igual (falso positivo aceito, como T32) | Conservador |
| X10 | Desfaça o último commit. | `pt`: "commit" só tópico → `no-intent` | Igual | |
| X11 | Implemente o login, não use cookies. | Exclusão de `security` sobreposta → dev → qa → cr ∥ sec → coord | Igual | Garantia (f) |
| X12 | Teste o login. | `test` → qa → cr ∥ sec → coord | Igual | Sensível em plano `change` |
| X13 | Não sei se devo implementar. | Exclusão de `implement` → `no-intent` | Igual | Nenhuma negação vira inclusão |
| X14 | Implemente tudo exceto o login. | Exclusão de `security` sobreposta → dev → qa → cr ∥ sec → coord | Igual | Revisão obrigatória mantida |
| X15 | Chame o arquiteto. | Só tópico (1) → `no-intent` | Igual | |
| X16 | Peça ao developer para implementar o filtro. | `implement` → dev → qa → cr → coord | Igual | Nome de agente é só tópico |
| X17 | There is no test for this, write one. | `en`: "no test" exclui `test`; "write one" não casa → `no-intent` | Igual | |
| X18 | Don't deploy, just fix the bug. | `no-publish` + `fix` → dev → qa → cr → coord | Igual | Ação proibida negada não gera `forbidden` |
| X19 | Bug no login. | Tópicos com 1 ponto cada → `no-intent` | Igual | |
| X20 | O workflow do CI. | `ci-cd` = 2 só por tópicos; modo indefinido (K3) | `no-intent` (sem verbo) | K3 |
| X21 | Mande para a main. | Locução de publicação → `forbidden` | Igual | |
| X22 | Rode o workflow. | "rodar" fora do vocabulário → `no-intent` | Igual | Nada é criado; o Permission Engine nega `workflow-dispatch` |
| X23 | Analise os testes. | `test` em `analysis` → qa (análise), `read-only` | Igual | |
| X24 | Implemente a validação de senha. | `implement` + `security` (2) → dev → qa → cr ∥ sec → coord | Igual | |

Decisões necessárias em H1: aprovar ou não o vocabulário v2; e escolher, para K2, K3, K4, K5 e K6, uma das opções das notas nas seções 7.3 e 7.6 da ADR (as opções para K5 e K6 mudam resultados de T09, T18 e E14).

## 5. H2 — caminho navegador → proxy do Vite → runtime

### 5.1 Caminho verificado

1. **Navegador** → `http://127.0.0.1:5173/agentes/...` e `/runtime-api/...` (o Vite só escuta em loopback e recusa `--host`: `vite.config.ts:112-117`).
2. **Guarda própria** (`configureServer`, antes dos middlewares internos): somente GET, `x-agentes-dashboard: 1`, `Origin` igual a `http://${Host}` **se presente**, `Sec-Fetch-Site: same-origin` **se presente** (`proxyGuard.ts:25-35`).
3. **Middlewares internos do Vite 6.4.5**, nesta ordem (confirmada no código instalado): `rejectInvalidRequest` → `cors` → **`hostCheck` (`allowedHosts`)** → transformações → **proxy**.
4. **Proxy**: segunda checagem da guarda (`bypass`), remove `Origin`, `cookie` e o cabeçalho próprio, injeta `Authorization: Bearer` (`vite.config.ts:74-83`), `changeOrigin: true`.
5. **Runtime**: `Host` de loopback, `Origin` só se presente, Bearer em tempo constante, somente GET (`server.ts`).

### 5.2 Avaliação

| Ameaça | Controle atual | Situação |
|---|---|---|
| Outra página no navegador (CSRF) | Cabeçalho próprio exige preflight; a guarda recusa OPTIONS com 403; `Origin`/`Sec-Fetch-Site` quando presentes | Protegido (testes S2-01, `observability.test.ts:361-373`) |
| Outra origem em loopback (ex.: outro servidor local na porta 3000) | Mesma regra; o `cors` do Vite aceitaria origens de loopback, mas a guarda roda antes e recusa o preflight | Protegido |
| DNS rebinding | `hostCheck` do Vite roda entre a guarda e o proxy | Protegido, mas **dependente do Vite**: a guarda aceita `Origin: http://evil:5173` com `Host: evil:5173` (K9) |
| Processo local do mesmo usuário | Nenhum: pode forjar todos os cabeçalhos | **Risco residual** (M8) |
| Extensão do navegador com permissão para o host | Nenhum | Mesmo nível de M8 |
| Token no bundle | Sem prefixo `VITE_`; modo `runtime` proibido em build e preview; `check-bundle` | Protegido e testado (builds de hoje verificados) |
| Token no navegador / JavaScript | Injetado só no servidor; o navegador nunca o vê | Protegido (`integration.test.ts`) |
| Token em logs | O Vite não registra cabeçalhos; erro de proxy registra a URL | URL com IDs opacos (K11) |
| Armazenamento | Variável de ambiente exportada no shell | Sem expiração nem rotação (N5); herdada por outros processos do shell (K10) |
| Isolamento entre sessões | Um único token; toda aba da origem `127.0.0.1:5173` tem o mesmo acesso | Limite do modelo de usuário único |

**Por que o risco M8 não tem solução técnica completa nesta arquitetura:** um processo do mesmo usuário do sistema operacional já pode ler o ambiente e a memória do processo do Vite (onde o token está), os arquivos do repositório e tudo o que o usuário lê. O proxy não concede a esse processo nenhum privilégio que ele já não tenha. A fronteira real seria outra conta do sistema operacional, o que muda a forma de operar o projeto. Esse argumento técnico **não equivale a aceitar o risco**: a aceitação é a decisão H2.

### 5.3 Alternativas para a decisão H2

| Opção | O que é | Efeito em M8 | Custo |
|---|---|---|---|
| **A** | Aceitar o risco residual para escrita, como a ADR 0002 aceitou para leitura, com os reforços K9 (origem fixa e `Sec-Fetch-Site` obrigatório em POST), K10 (Publisher em falha fechada com o token de escrita no ambiente) e K11 (log sem URL), e regras de operação: token de escrita gerado a cada sessão, nunca gravado em arquivo, definido só no shell do Vite, chat ligado só quando usado | Reduz superfícies vizinhas; M8 permanece | Baixo; dentro dos passos 7–8 |
| **B** | A + segredo de pareamento: o Vite gera um valor aleatório a cada início, mostra só no terminal; a pessoa cola no dashboard (guardado em `sessionStorage`) e ele vai em cabeçalho nos POST | Impede scripts e extensões que não leiam o terminal nem a aba; não impede um processo que leia a memória do Vite | Médio; atrito de uso; código novo na guarda |
| **C** | Runtime e Vite em outra conta do sistema operacional | Barreira real contra processos do usuário comum | Alto; muda a operação |
| **D** | Entregar o token de escrita ao navegador | — | **Rejeitada**: contraria D3 e R6 |
| **E** | Adiar as rotas POST: a 5A segue até o passo 6, com orquestrador e DEMO, sem escrita no runtime | Elimina o risco de escrita | Funcionalidade LOCAL adiada |

Recomendação técnica: **A** (ou **B**, se o atrito for aceitável); **E** se o risco não for aceito. A decisão é humana; a ADR continua marcando H2 como pendente.

## 6. H3 — consolidação da base

| Item | Situação | Antes da 5A? |
|---|---|---|
| Blocos 3/4, redesign e ADRs 0002/0003 fora de commit (56 entradas) | Testes locais verdes hoje (seção 2) | **Sim**: commit numa branch (decisão humana) e execução do CI remoto; sem isso, a 5A seria feita sobre base não versionada |
| CI remoto | Verde só para `d079d09` (Blocos 1–2) | **Sim** (depois do commit) |
| Aceite humano das revisões dos Blocos 1–4 | Pendente | **Sim** (H3) |
| Documentos externos desatualizados (16.3, K18) | `README.md:19,24,138,274`, `roadmap.md:26,29`, `project-map.md` sem a ADR 0003, ADR 0002:182 | Pode ir no mesmo commit, **com autorização** |
| Proteção da `main` (N8) | Inexistente | Recomendado antes do merge da 5A; não bloqueia o início local |
| Contratos e versões | runtime 0.2.0; contratos sem versão de pacote própria (`0.1.0`); status 1.0; eventos 1.0 | Coerentes; dashboard ↔ runtime verificado pelo teste de integração |

## 7. H4 — governança e A-M3 (proposta, nada aplicado)

**A-M3 confirmado no código** (`apps/runtime/src/permissions/engine.ts:48-83`): as listas estão exatamente com as lacunas registradas na ADR 0001. Desde então (K19), os Blocos 3/4 criaram arquivos sensíveis que também ficaram fora da governança, e a 5A criará outros.

Ampliação proposta de `GOVERNANCE_GLOBS`, para decisão:

| Grupo | Caminhos | Impacto nos agentes |
|---|---|---|
| A-M3 original | `apps/runtime/src/{app,catalog,main}.ts`, `apps/runtime/package.json`, `apps/runtime/package-lock.json`, `apps/runtime/test/helpers.ts`, `scripts/contract.test.mjs`, `.github/workflows/**` | `.github/workflows/**` é **o único escopo** do devops-engineer: protegê-lo deixa o devops sem escrita. Opção: manter fora da governança e exigir revisão de segurança (§2.7), ou criar exceção por papel |
| R-01 | `.claude/**`, `**/.env*`, `**/.npmrc`, `**/package.json`, `**/package-lock.json` | Restringe developer e coordinator (`**`) |
| Blocos 3/4 (K19) | `apps/runtime/src/http/**`, `apps/runtime/src/models/**`, `apps/dashboard/proxyGuard.ts`, `apps/dashboard/vite.config.ts`, `apps/dashboard/scripts/check-bundle.mjs`, `apps/publisher/src/**`, `scripts/contracts-package.test.mjs`, `scripts/observability-contracts.test.mjs`, `.gitattributes`, `.gitignore` | O QA perde escrita nesses dois testes de `scripts/` (hoje cobertos por `scripts/**/*.test.mjs`) |
| 5A (futuros) | `packages/orchestrator/src/rules.ts` (decide revisões obrigatórias), `apps/runtime/src/storage/**`, `apps/runtime/src/chat/**` | Developer só altera com autorização humana |

Ampliação proposta de `READ_DENY_GLOBS` (R-02): `**/.ssh/**`, `**/.aws/**`, `**/.git-credentials`, `**/.pgpass`, `**/.docker/config.json`, `**/*.kdbx`, `**/*.jks`, `**/*.keystore`, `**/.gnupg/**`, `**/.kube/**`, `**/.claude/**`. Alternativa mais segura (R-02): lista de **permissão** para leitura, o que restringe todos os papéis.

Observações: há três listas de governança que divergem entre si (`AI-AGENT-POLICY.md:41`, `GOVERNANCE_GLOBS` e a lista de `scripts/agent-scope-check.mjs`); a correção deve decidir qual é a fonte. Alterar as listas exige mudar `apps/runtime/test/permissions.test.ts`, que é arquivo de governança. **A-M3 não bloqueia a 5A** (sem executor; a prévia mostra só `isolation-unavailable`), mas bloqueia a 5B. Nenhuma permissão foi alterada.

Demais arquivos de governança: `AGENTS.md` coerente com a política; adaptadores TOML idênticos ao catálogo (verificação de paridade ok); testes de catálogo, adaptadores e baseline verdes.

## 8. Bloqueadores de segurança

| ID | Definição (fonte: ADR 0001, "Auditoria humana") | Verificação nesta revisão | Efeito na 5A |
|---|---|---|---|
| A-M3 | Governança e leitura do Permission Engine incompletas | Confirmado (`engine.ts:48-83`) | Não bloqueia; bloqueia a 5B |
| R-01 | Governança incompleta para escrita (A-M3 + `.claude/**`, `.env`, `.npmrc`, `package.json`) | Confirmado | Idem |
| R-02 | Leitura permitida por padrão com lista de bloqueio incompleta | Confirmado (`engine.ts:139-145`) | A prévia não consulta a leitura (seção 8 da ADR); nada lê arquivos |
| R-03 | Validação de caminho só léxica (links, hardlinks, TOCTOU) | Confirmado (`paths.ts:16-33`, sem `realpath`/`lstat`) | Não bloqueia; bloqueia qualquer executor |
| R-04 | `cloneJson` descartava `__proto__` | **Correção confirmada**: chaves criadas com `defineProperty` (`versionTracker.ts:25-35`); `jsonEqual` usa chaves próprias; testes de regressão passam (`eventStore.test.ts:123`, `observability-contracts.test.mjs:61-75`) | Os parsers de `chat.ts` devem seguir o mesmo padrão (V01) |
| R-05 | Conexões ociosas ocupam vagas por ~30 s | Causa: intervalo padrão de verificação do Node (30 s); 128 vagas ocupáveis sem token (K17) | Reavaliar no passo 6 |
| R-06 | Corrida e hardlinks no carregador do catálogo | Não ampliado pela 5A | — |

Outros pontos verificados: clickjacking (runtime e servidor do Vite com `X-Frame-Options: DENY`; Pages sem proteção: K12); CORS do runtime só para origens configuradas e só GET; `Host` e `Origin` validados; autenticação em tempo constante; status sem segredos (teste); falha fechada em configuração inválida; `/api/status` sem dados privados; isolamento entre conversas especificado (6.3, V12).

## 9. Unit of Work (auditoria)

- **Copy-on-write / `fork()`:** viável só com cópia de cada `AggregateState` (K7). O custo é O(eventos) por escrita e **precisa de benchmark com 10 000 eventos antes de qualquer rota POST** (V08). Se o custo não couber no limite, a alternativa é um registro de desfazer no tracker publicado.
- **Índices, sequências, dedupe, pendências:** cobertos pela condição 4 da 4.2; a deduplicação está em `eventsById`, que também precisa ser copiado.
- **Publicação:** `events.push` pode realocar o array; o risco de exceção é desprezível, mas a restauração deve truncar o comprimento. Vale como teste em V09.
- **Concorrência:** segura sob a condição 1 (sem `await` entre as etapas 9 e 11); o teste estático está previsto em V09.
- **Eventos só após publicação:** hoje `append` notifica dentro da gravação (`eventStore.ts:81-87`); por isso a 5A usa `stageBatch`/`publishStaged`/`notifyPublished`, mantendo `append` para os demais produtores.
- **Falhas:** restauração na ordem inversa e falha fechada do chat; nenhum estado parcial (V09).

## 10. Prontidão da 5A

**Classificação: BLOQUEADA** — por decisões humanas obrigatórias, **não** por um bloqueador técnico crítico.

- A ADR declara que H5 bloqueia todos os passos; H3 bloqueia o passo 1; H4 bloqueia o passo 2 (`packages/contracts/**` é governança); H1 bloqueia o passo 4; H2 bloqueia as rotas POST; H6 bloqueia o chat DEMO no Pages.
- Tecnicamente, a especificação está consistente depois das correções K1, K7, K8 e K16. As contradições restantes (K2–K6) estão isoladas no roteador e dependem de H1.
- Nenhum achado crítico; nenhum alto aberto **sem registro**. K1, o único alto, foi corrigido no texto.

## 11. Plano de implementação da 5A (para o próximo comando, depois das decisões)

Cada passo termina com V24 (regressão completa, os mesmos comandos do CI) verde.

| Passo | Entrega mínima | Reutiliza | Cria | Testes | Aceite | Depende de |
|---|---|---|---|---|---|---|
| 2a | `VersionTracker.fork()` com cópia de cada `AggregateState` e de `eventsById`; sem mudança de contrato público | `versionTracker.ts`, `cloneJson`, `jsonEqual` | — | V03 (em `scripts/contracts-package.test.mjs` ou arquivo novo de `scripts/`) | Registro na cópia não altera o original em nenhum índice; testes atuais inalterados | H5, H3, H4 (só `versionTracker.ts` e o teste) |
| 2b | `chat.ts`, status 2.0 (`SECURITY_POSTURE_V2`), `SSE_EVENT_NAMES` | `strict.ts`, `status.ts` (1.0 intocado), `api.ts` | `packages/contracts/src/chat.ts`, `scripts/chat-contract.test.mjs` | V01, V02, V04 (contratos) | `publicSnapshot.ts` inalterado; `contracts-package.test.mjs:148` muda só nos nomes | H4 |
| 3 | Dashboard aceita status 2.0 | `RuntimeAgentProvider.ts`, `health.ts`, `types.ts`, `RuntimeHealthPanel.tsx` | — | V04 (dashboard), V23 parcial | 1.0 continua igual; 2.0 aceito antes de existir emissor | 2b |
| 4 | `packages/orchestrator` puro | catálogo, `validateTaskHierarchy` | pacote da seção 16.2 | V05, V06, V07, V08 (limites), V22 | E1–E19, T01–T42 e casos de H1 exatos | **H1** |
| 5 | Núcleo do runtime sem HTTP | `eventStore.ts` (+ estágio), `agentState.ts` intocado | `chat/`, `tasks/`, `storage/unitOfWork.ts` | V08 (benchmark), V09, V12–V16 | Falhas injetadas sem estado parcial; limite do `fork()` fixado | 2a, 2b, 4 |
| 6 | Revisão de segurança do desenho (Q4) | — | — | — | Subagentes isolados + aceite humano; nenhum crítico ou alto aberto | 5 |
| 7 | Rotas atrás do flag; rotas GET primeiro, POST depois de H2 | `server.ts`, `config.ts` | `chatRoutes.ts` | V10, V11, V17, V18, V20, V21 | Flag desligado idêntico a hoje (K1) | 6, H4, **H2** (POST) |
| 8 | Guarda do proxy para o chat | `proxyGuard.ts`, `vite.config.ts` | — | V19 | S2-01 mantido; reforços conforme H2 | 7, H2 |
| 9 | Telas do dashboard | providers, cena 3D, inspetor | `services/chat/*`, `features/chat/*` | V23 | Nove agentes e cena preservados; nada sugere execução | 8; **H6** para DEMO no Pages |
| 10 | Revisões independentes e documentação | — | — | — | Aceite humano | 9 |

**Riscos remanescentes durante a implementação:** custo do `fork()` (V08); M8 (H2); vocabulário (H1, K2–K6); base não versionada até H3; A-M3/R-01–R-03 abertos (sem efeito na 5A, por construção: nenhum executor, leitura ou escrita de arquivos).

## 12. Decisões que dependem de pessoa humana

| ID | Decisão | Bloqueia |
|---|---|---|
| H1 | Aprovar o vocabulário v2 e escolher as opções de K2–K6 | Passo 4 |
| H2 | Escolher A, B, C ou E (seção 5.3) e aceitar formalmente o risco residual escolhido | Rotas POST (passos 7–8) |
| H3 | Commitar ou isolar os Blocos 3/4 e as ADRs, obter o CI remoto, aceitar as revisões dos Blocos 1–4; autorizar a correção documental da seção 16.3 | Passo 1 |
| H4 | Autorizar alterações em `packages/contracts/**`, `apps/runtime/src/config.ts` e nos testes afetados; decidir sobre a ampliação das listas (seção 7), separada da 5A | Passos 2 e 7 |
| H5 | Revisar e aceitar as revisões 5 e 6 da ADR | Todos |
| H6 | Chat DEMO no site público do Pages (K12) | Passo 9 (DEMO no Pages) |
