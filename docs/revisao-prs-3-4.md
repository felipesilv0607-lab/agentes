# Revisão técnica preparatória das PRs #3 e #4 (2026-12-23)

> **Natureza:** relatório preparado por IA (Claude e 5 subagentes revisores independentes entre si, todos IA).
> **NÃO é revisão humana e NÃO aprova nada.** Ele serve para orientar o revisor humano externo exigido pela
> proteção da `main`: 1 aprovação, `enforce_admins`, e o dono não pode se autoaprovar. Severidades e
> estados foram conferidos no código. "Corrigido" quer dizer que há commit local em `feat/block-5b` com
> teste: a correção **não** está na PR #3 e só chega ao remoto com push autorizado.

## 1. Estado confirmado

| Item | Valor |
|---|---|
| PR #3 | `feat/block-5a` → `main`, rascunho, `c216307`, +40 990/−1 264 em 239 arquivos |
| PR #4 | `feat/block-5b` → `feat/block-5a` (empilhada), rascunho, remoto em `8b67528`, +7 820/−129 em 83 arquivos |
| Proteção da `main` | 1 aprovação, `enforce_admins: true`, checks `verify-and-build` e `scope-checker-tests`, `strict: false` |
| Revisões existentes | Só o robô do CodeQL (`github-advanced-security`): 3 alertas na #3 e 4 na #4. Nenhuma revisão humana |
| CI | Código `1d66138`: 51452126310 com sucesso. Documental `8b67528`: 51453995349 com sucesso |
| Local | `feat/block-5b` à frente de `origin` (`2591310` e as correções desta revisão), **sem push** |

## 2. PR #3: achados

| # | Sev. | Achado | Onde | Estado |
|---|---|---|---|---|
| A1 | **Alta** | A varredura de segredos liberava **qualquer** chave RSA ou OPENSSH: a lista geral tinha o hash dos cabeçalhos genéricos, e a regra casa só o cabeçalho | `scripts/secret-scan-allow.sha256`, `secret-scan.mjs:34` | **Corrigido** em `06a8ea8`: `private-key` proibido na lista geral; exceções do histórico por commit; teste e controle positivo |
| M1 | Média | Pedido proibido ("deploy", "publique") escapa da detecção com homóglifos (cirílico е/і) e some do plano sem aviso | `packages/orchestrator/src/normalize.ts:34-38`, `route.ts:172-174` | **Aberto.** Na 5A é só prévia (`executable:false`). Precisa de tratamento de confusáveis ou de escrita mista (UTS #39) antes da S20 |
| M2 | Média | O CodeQL aponta dois alertas de corrida em código de produção, não só de teste. No `store.ts`, a corrida era real | `apps/publisher/src/store.ts:51`; `apps/runtime/src/catalog.ts:61` (mitigado por `fstat` e dev/ino) | `store.ts`: **corrigido** em `8f84e88`. `catalog.ts`: triagem registrada (R-06, plano §2.4/2.5); dispensa formal pelo humano |
| M3 | Média | A persistência do Bloco 7 entra com a ADR 0007 ainda **proposta**: texto em claro, sem exclusão, e a exceção Q1 da ADR 0003 deixa de valer quando se liga | `config.ts:16-18,90-100`, `app.ts:95`, `journal.ts:22` | **Decisão humana (D8).** Desligada por padrão; o runbook deve dizer para não ligar sem a decisão |
| M4 | Média | Testes de contrato que o CI executa estão fora da lista de governança; o `qa-engineer` pode alterá-los | `packages/agent-catalog/src/governance.ts:93-102` | **Aberto** (governança; mudança de escopo dos agentes = decisão humana) |
| M5 | Média | Arquivos do dashboard que escolhem o provedor no bundle não estão na governança | `selectChatProvider.ts`, `RuntimeChatProvider.ts`, `observability/selectProvider.ts` | **Aberto** (mitigação: `check-bundle` está governado) |
| M6 | Média | `strict: false` na `main`: a #4 pode ser integrada sem CI sobre a combinação com a #3 | proteção da `main` | **Decisão humana** (configuração do GitHub) |
| B1 | Baixa | Relógio que volta impede o runtime de iniciar (idempotência) | `chat/idempotency.ts:73-75` | Corrigido **só na #4** (`eb1cbbd`), ver §4 |
| B2 | Baixa | Reinícios seguidos esgotam a capacidade de idempotência (limite de taxa só em memória) | `rateLimit.ts:38` | Aberto (com persistência ligada) |
| B3 | Baixa | A varredura `--history` não vê a resolução de merges (`git log -p` sem `-m`) | `secret-scan.mjs:169` | Aberto |
| B4 | Baixa | O contrato do snapshot aceita minuto, mas a ADR 0002 pede 5 min; o provedor publicado não confere o sha256 de `latest.json` nem recusa versão mais antiga | `publicSnapshot.ts:114`, `PublishedSnapshotProvider.ts:127-133` | Aberto |
| B5 | Baixa | A CSP de `vercel.json` diverge da CSP em meta | `apps/dashboard/vercel.json` | Aberto (remover ou alinhar) |
| B6 | Baixa | Comentários e documentos desatualizados (`deploy.yml:251-254`, ADR 0006 linha 4, ADR 0001 linha 49); comentário de `childEnvironment` promete mais do que o código faz | vários | Aberto |
| B7 | Baixa | A #3 leva código ainda sem chamador (sandbox, aprovação, workspace) e as ADRs 0005–0007 propostas | `apps/runtime/src/{sandbox,approval,workspace}` | **Decisão humana:** escopo da #3 |
| I1 | Info | Alerta CodeQL `checkBundle.test.ts:35` (escape incompleto, código de teste, sem efeito prático) | — | Dispensa formal ou escape completo |

**Sem achados** (conferido pelos revisores):
- HTTP: Host em loopback, Origin em lista exata, cabeçalhos duplicados recusados, caminho canônico, tokens comparados com `timingSafeEqual`, leitura ≠ escrita, limite de taxa antes do corpo, limites de corpo e de SSE;
- chat: cursor com HMAC, Unit of Work com falha fechada, journal com cadeia de hashes e só acréscimo;
- Permission Engine: nega por padrão, traversal, ADS, nomes 8.3;
- `tar`;
- proxy local: lista fechada de rotas, origem fixa;
- `vite.config` só em loopback; `check-bundle`;
- nenhum XSS: sem `innerHTML` nem `eval`;
- parsers estritos;
- Publisher: forma canônica e confirmação digitada;
- orquestrador determinístico;
- workflow: `contents: read`, actions fixadas por SHA, deploy só da `main` com tripla guarda, nenhum segredo.

## 3. PR #4: achados

| # | Sev. | Achado | Onde | Estado |
|---|---|---|---|---|
| P1 | Média | O portão da S20 é um booleano único: ao abrir, papéis de escrita ficam liberados junto com os de leitura (a ADR pede liberação gradual, Z12/R11) | `coordinator.ts:612,630`, `tools.ts:108-112` | **Aberto: pré-requisito da D6.** Lista de `accessMode` por etapa antes de abrir |
| P2 | Média | O `/loop` somente leitura no nível da montagem não era provado (só o `--permission` do Node) | `loopContainer.ts` | **Corrigido** em `8b64738`: a sondagem usa o mesmo bind e exige `ro`; controle real com `/loop` gravável |
| P3 | Média | No Linux nativo, o preparo 0700 não seria legível pelo uid 10001 | `loopContainer.ts` (`stageLoopModules`) | **Corrigido** em `8b64738` (0755). Só comprovável em Linux (D4) |
| P4 | Baixa | `rmSync` sem tratamento podia derrubar o runtime (EPERM/EBUSY) e omitir o fim | `loopContainer.ts` (`finish`) | **Corrigido** em `8b64738` |
| P5 | Baixa | O passo do laço conferia só o estado da tarefa (sem hash do plano nem agente) | `coordinator.ts:511` | **Corrigido** em `8b64738`, com teste |
| P6 | Baixa | Alerta CodeQL de viés por módulo no código de aprovação (falso positivo: 32 símbolos) | `coordinator.ts:646` | **Endurecido** em `c56f22c` (`randomInt`), com teste de alfabeto |
| P7 | Baixa | O código Z22 sai por `console.log`: se o stdout for para log, o código fica gravado | `main.ts` | Aberto (reavaliar na D6) |
| P8 | Baixa | `create` tardio pode deixar contêiner `Created` (nunca iniciado); sondagem feita uma vez por fábrica; teto de vida conta iterações, não relógio | `loopContainer.ts` | Registrado (sem execução; falha segura) |
| P9 | Baixa | `revokeTask` sem a conversa; testes de AST dependem do TypeScript do dashboard | `approvalService.ts`, `executionGate.test.ts` | Registrado |
| I2 | Info | Alertas CodeQL `loopContainer.ts:207` (mitigado: `fstat`, `nlink`, `realpath`, `wx`) e `loopIsolationProbe.ts:34` (teste negativo dentro do contêiner) | — | Dispensa formal pelo humano |

**Sem achados** (conferido):
- S20 fechada de verdade: literal congelado, `launcher`/`sandbox` nulos, 423 antes de qualquer consumo, guardas de AST;
- vínculo da aprovação: hash cobre os 11 campos, comparação em tempo constante, 5 tentativas, uso único;
- cancelamento só com parada confirmada: sem confirmação, `intervention-required` trava novas aprovações;
- reinício não retoma nada;
- cancelar a tarefa encerra as execuções dela;
- idempotência, capacidade e `revision`;
- endurecimento do contêiner;
- supervisor PID 1;
- fim informado só depois de confirmado;
- limpeza só por id, nome ou rótulo exclusivo;
- sondagem estrita com falha fechada;
- lançador fora da produção.

## 4. Dependência entre as PRs e ordem de integração

- A #4 depende da #3, que fornece `chatService.getTask/getPlan/subscribe`, `ChatError`, o limitador, a Unit of Work, o journal e as rotas. **A #4 não pode entrar antes da #3.**
- **A #4 contém correções de código que veio na #3:**
  - persistência B1 (`eb1cbbd`), B2 e B3;
  - `guarded()`;
  - `takeOps()`;
  - a varredura de segredos A1 (`06a8ea8`);
  - o `readRegular` do Publisher (`8f84e88`).
- Integrar a #3 sozinha leva à `main` a falha A1 e o bug de relógio B1.
- Opções para o revisor humano:
  - (a) portar essas correções para a #3 antes do merge (recomendado para A1);
  - (b) integrar #3 e #4 em sequência imediata, com CI sobre a combinação (ver M6).

## 5. O que obrigatoriamente exige revisão humana externa

1. Aprovação da PR #3 (e depois da #4), feita por um revisor que não seja o dono. A IA não substitui.
2. Ordem de integração e porte das correções (§4); `strict` na proteção da `main` (M6).
3. Escopo da #3: código ainda sem chamador e ADRs 0005–0007 propostas (B7); persistência e Q1 (M3).
4. Governança dos agentes (M4, M5, `workspace-write` do coordinator).
5. Dispensa formal dos alertas do CodeQL (M2/catalog, I1, I2).
6. Modelo de ameaça do proxy local (cabeçalhos forjáveis por processos locais, token de escrita no SSE) e estratégia de CSP do Pages.
7. Antes da S20: SR-8, etapas por papel (P1), homóglifos (M1), código Z22 no stdout (P7), identidade do aprovador, isolamento em Linux (D4).

## 6. Testes recomendados ao revisor

- Rodar `persistence.test.ts` sobre a #3 isolada (B1).
- Matriz de homóglifos (cirílico, grego, letras fullwidth) nos termos de publicação (M1).
- Com o portão aberto, `prepare` de um agente de escrita na etapa 1 deve ser recusado (P1).
- `test:sandbox` num Docker real em Linux (D4).
- Uma chave RSA ou OPENSSH fictícia nova num arquivo qualquer gera achado (A1; já coberto em `secret-scan.test.mjs`).

## 7. Guia para a revisão humana (atualização de 2026-12-23, retomada do comando mestre)

> Redigido pela IA que implementou as correções. **Revisão de IA não é aprovação humana.** Nada abaixo foi enviado ao remoto: as PRs no GitHub ainda mostram `c216307` (#3) e `8b67528` (#4). Para o revisor ver estas mudanças é preciso um push, que depende de autorização do usuário.

### 7.1 PR #3 — `feat/block-5a` (base `main`)

**Objetivo.** Blocos 1 a 5A:
- contratos, catálogo e governança dos agentes;
- orquestrador determinístico, runtime com persistência local, Publisher;
- dashboard (DEMO, LOCAL, PUBLICADO) e CI.

Nenhuma execução real.

**Arquitetura (onde olhar).**
- `packages/contracts/src/*`: fronteiras validadas.
- `packages/orchestrator/src/{normalize,route,index}.ts`: recusa de publicação e normalização.
- `packages/agent-catalog/src/governance.ts`: o que nenhum agente escreve.
- `apps/runtime/src/{app.ts,storage/*}`: REST/SSE, journal e idempotência.
- `apps/publisher/src/store.ts`: `readRegular`.
- `apps/dashboard/src/services/observability/*`: PUBLICADO e anti-retrocesso.
- `scripts/secret-scan*.mjs`: árvore e histórico.

**Correções locais desde `c216307`:** 20 commits, 30 arquivos, +728/−74.
- **Alta**
  - `6138607` (A1): a lista geral liberava toda chave RSA/OPENSSH. Base em `c7fae16` e `515fa2c`: exceções do histórico presas a commit.
- **Médias**
  - `73daeb8` e `2fe4e7e` (homóglifos): mapa de confusáveis, preenchedores invisíveis e "palavra suspeita → esclarecimento". Antes, num pedido misto a intenção de publicar sumia e saía um plano.
  - `57418a8` e `fcb8123` (M4/M5 e L-2): mais arquivos sob governança, com redução de escopo apenas.
  - `2076dd1` (M-2): um snapshot com data no futuro travava o PUBLICADO.
- **Baixas**
  - `a8a39c3` e `3afa826`: TOCTOU e casos de borda no `readRegular`.
  - `13af897` e `6aca531`: o `--history` passa a ver merges, linhas `++`, mensagens, tags e caminhos.
  - `69f2496`: escape no teste; CSP sem `data:`.
  - `17a15f6`: grade de 5 min.
  - `6f4eced`: anti-retrocesso.
  - `3e5975a` e `c6b87a9`: limite em bytes UTF-8.
- **Persistência (portes da 5B)**
  - `c07ae06`: relógio que volta.
  - `7017d6e`: B4 alternativa A, `takeOps` sem reter histórico.
  - `c8cc9e5`: journal fechado em falha de inicialização.

**Evidências locais** (worktree da 5A, Windows; não é o CI remoto):

| Suíte | Resultado |
|---|---|
| orquestrador | 309/309, matriz de 234 linhas inalterada |
| Publisher | 51/51 |
| dashboard | 79/79, typecheck e lint ok |
| testes de escopo e governança | 98/98 |
| secret-scan | 13/13; árvore e `--history` ok |
| runtime | 261 (260 ok, 1 pulado), typecheck ok |
| scripts | 254 (252 ok, 2 pulados) |

Mutações mortas em cada correção nova. Ao reproduzir os homóglifos, 5 de 6 variantes escapavam antes da primeira correção. A revisão cruzada (IA) achou mais 15 caracteres e 8 preenchedores que ainda escapavam; todos cobertos em `2fe4e7e`.

**Riscos residuais.**
1. O mapa de confusáveis é fechado. Uma palavra inteira feita só de letras de outra escrita, sem letra latina, fica apenas "não reconhecida": não gera plano nem recusa. Palavras russas, gregas ou com ß/æ/ø passam a pedir esclarecimento.
2. As corridas do `readRegular` (FIFO, sumiço, crescimento) não têm teste determinístico.
3. As 8 exceções do histórico cobrem apenas cabeçalhos fictícios. 4 delas são mensagens de commits ainda locais.
4. Código ainda sem chamador e as ADRs 0005 a 0007 continuam propostas (B7).

**Atenção especial.**
- `normalize.ts`: `hasSuspiciousToken` é uma mudança de comportamento que ainda precisa ser ratificada na emenda da ADR 0003 (`docs/propostas/emenda-adr-0003-confusaveis.md`).
- `scripts/secret-scan-history-allow.sha256`: confira cada exceção.
- `governance.ts`: confirme que só reduz escopo.

**Dependências.** Nenhuma. É a base da #4.

### 7.2 PR #4 — `feat/block-5b` (base `feat/block-5a`)

**Objetivo.** Bloco 5B, ADR 0004 rev. 2 aceita:
- Coordinator de execução;
- aprovação com código de uso único, preso à tarefa e ao hash;
- cancelamento só com término confirmado;
- recuperação após reinício;
- lançador em contêiner com isolamento **medido**.

A S20 continua fechada: `realExecution: false` e etapa `"closed"`.

**Arquitetura.**
- `apps/runtime/src/execution/{gate,coordinator,announce}.ts`
- `apps/runtime/src/sandbox/{loopContainer,containerLauncher}.ts`
- `apps/runtime/src/app.ts`: montagem única, com `launcher`/`sandbox` nulos.
- `apps/dashboard/src/features/chat/ExecutionPanel.tsx` e `services/execution/*`
- `docs/operacao-runbook.md`

**Correções locais desde `8b67528`:** 14 commits próprios e 2 merges da 5A (`fddff7d`, `cb1a488`), sem rebase nem force. São 45 arquivos, +1339/−139.
- `c56f22c`: código de aprovação com `randomInt`.
- `8b64738`: M1, M2, B1 e B3 da revisão da #4.
- `b3f7764` (P1): etapas cumulativas `closed → read-only → docs → tests → write` no portão; a aprovação é recusada com 423 sem consumir o código.
- `5c7e5e4` (P7): o código só aparece num terminal interativo.
- `12e0bdc`: o cliente de execução do dashboard passa a ser governança.
- `34c09f1` (P8): a limpeza da sondagem só confirma após ausência estável.
- `457cf96`, achados da revisão cruzada:
  - varredura sem escopo recusada;
  - guardas da AST em todo o `src`, com chaves entre aspas, computadas e acessores;
  - Coordinator importável só em `app.ts`;
  - varredura só de sondagens paradas;
  - prazos limitados.
- Documentação: `a487a2e`, `61b4954` (proposta 404, **não aplicada**), `3433e7c` (proposta do job Docker, **não aplicada**), `79757ef`, `2591310`.

**Evidências locais** (Windows, sobre `cb1a488`):

| Suíte | Resultado |
|---|---|
| runtime | 360 (358 ok, 2 pulados) |
| scripts | 254 (252 ok, 2 pulados) |
| dashboard | 89/89 |
| Publisher | 51/51 |
| orquestrador | 309/309 |
| typecheck e lint | ok |
| secret-scan (árvore e histórico) | ok |
| adaptadores | idênticos |
| builds DEMO e PUBLICADO | ok, com `check-bundle` |

Docker real (`test:sandbox`, sobre `457cf96`):
- **27/27** com a máquina ociosa, sem sobras;
- **24/27** com outra suíte rodando em paralelo. A sondagem passa de 15 s e **falha fechada**: o lançador se declara não isolado e os testes que dependem dele falham, sem fingir que passaram.

Linux (imagem fixada, uid 1000, sem rede):
- `loopContainer` 13/13;
- runtime 341/357 e scripts 206/253. As falhas são todas por falta de `git` na imagem: **D4 continua não executado**.

**Riscos residuais.**
1. Isolamento medido apenas no Docker Desktop/WSL2; falta Docker nativo em Linux (D4).
2. As guardas da AST são heurísticas. Um portão aberto por `JSON.parse` ou por reflexão continua fora do alcance; a proteção real é a montagem única em `app.ts` mais a revisão humana.
3. O código de aprovação no terminal fica gravado em histórico de rolagem, `script` ou `tmux`. No Git Bash (mintty) sem `winpty`, a aprovação é impossível (documentado no runbook).
4. O status `executionGate` mostra só `realExecution`, não a etapa (Info 5, proposto).
5. A marcação do painel de execução vai inerte para o bundle PUBLICADO: sem endpoint, `/api/executions` é proibido pelo `check-bundle` e o painel só renderiza com o chat local.
6. Sondagens concorrentes em processos diferentes da mesma instância ainda podem se cruzar e falham fechadas.

**Atenção especial.**
- `gate.ts`: a ordem das etapas (Z12) é decisão sua.
- `coordinator.ts`, em `approve`: ordem das verificações e o que é consumido.
- `loopContainer.ts`: filtros do Docker em `sweepContainers`, removendo só o que pertence a esta instância.
- `executionGate.test.ts`: o detector único e o seu controle positivo.

**Dependências.** Depende da #3; a 5B já contém a 5A inteira (merge `cb1a488`). Integrar a #3 primeiro e, em seguida, a #4, com CI sobre a combinação.

### 7.3 Ordem sugerida para a sua revisão

1. Push das duas branches, se você autorizar; depois, ver o CI.
2. #3: `secret-scan*`, `normalize.ts` e `governance.ts`.
3. #4: `gate.ts`, `coordinator.ts`, `loopContainer.ts` e o runbook.
4. Decisões D1 a D11 (plano §0.7 e §0.9).

### 7.4 Atualização de 2026-12-28

Substitui as contagens e os riscos correspondentes de 7.1 e 7.2. **As duas branches foram enviadas em 2026-12-28**: a #3 está em `fd74398` e a #4 em `457dbec`. CI com sucesso nas duas, mas o check "CodeQL" falha; triagem no plano §0.10.

- **PR #3:** 25 commits desde `c216307`, 42 arquivos, +973/−100. Novos: `ad41ea4`, `260f541`, `e24e486`, `6eadd3b`, `fd74398`.
- **PR #4:** os mesmos cinco por `cherry-pick -x` (`944417f`, `c46f984`, `f392a02`, `81d3cf7`, `b14af20`), mais `a7e4588`, `76f0304` e `f9c4c56`.
- **O que cada um corrige e as evidências:** [plano §0.10](plano-conclusao.md).

**Riscos de 7.1 e 7.2 que mudaram:**
- 7.1, risco 1: palavra inteira em outra escrita agora pede esclarecimento. Isso inclui pedidos legítimos em chinês, russo ou grego.
- 7.1, risco 2: as corridas do `readRegular` têm teste determinístico. O caso FIFO passou no CI (Linux).
- 7.2, risco 2: o detector pega também `JSON.parse`, `Reflect.set`, atribuição e campo de classe. Continua heurístico.
- 7.2, risco 3: alternativas em [`codigo-aprovacao-exposicao.md`](propostas/codigo-aprovacao-exposicao.md).

**Confira com atenção:**
- `http/server.ts`, `routeExecution`: a exceção vale só para `cancel`.
- `normalize.ts`: a mudança de comportamento acima depende da emenda da ADR 0003.
- A expressão de chave privada, que precisa ser igual nas quatro guardas.
- A #4 não dispara o CI sozinha: `deploy.yml` só reage a `pull_request` para `main`. As execuções dela foram manuais.

### 7.5 Alertas 5, 6 e 7 do CodeQL (2026-12-28; enviados em 2026-12-29)

Os três entram pela **PR #3**, não só pela #4, como este guia e o plano indicavam. Correção, evidência e riscos: [plano §0.11](plano-conclusao.md).

- **PR #3:** `04b726e` (backup) e `bdba95b` (verificador), sobre `fd74398`.
- **PR #4:** os mesmos dois por `cherry-pick -x` (`362627b`, `ed30564`), mais os commits de documentação. Os arquivos corrigidos são idênticos nas duas branches, exceto dois de teste que já divergiam (`ioBoundary.test.ts` e `agent-scope-check.test.mjs`).

**Confira com atenção:**
- `journal.ts`: `createBackupStage`, `reserveFile`, `fillReserved` e `discardReserved`. É o único trecho do journal que apaga arquivos, e só os que ele mesmo criou.
- `journal.ts`: diretório de dados gravável por grupo ou outros (POSIX) agora recusa o backup.
- `agent-scope-check.mjs`: `readStable` e a seção "Encerramento do agente", com o código C# do Job Object.
- Mudança de uso: `check` sem violações agora devolve 2. Só `run` devolve 0.
- `ioBoundary.test.ts`: a lista de funções de arquivo permitidas ao journal cresceu.
- O check do CodeQL da #3 não cobre 74 arquivos de código: [`codeql-cobertura.md`](propostas/codeql-cobertura.md).

### 7.6 Atualização da finalização (2026-12-28; enviada em 2026-12-29)

**Cabeças no GitHub:** #3 em `a29ae92`, #4 em `be26e7d`. Há commits locais posteriores (7.7). Resultado do CI, alertas novos (12 e 13) e pendências: plano §0.12.

Lista de commits, evidências, ordem de integração e conflitos: [plano §0.12](plano-conclusao.md).

- **PR #3, novos:** `9c1fb20` (sobras de backup e restauração), `173ad6a` (instruções do Codex), `3c55686` (saída do `run`). Estão também na #4, pelo merge local `a909e99`.
- **PR #3, correções da revisão de `a909e99`:** `a3653f5` (a limpeza não alcança uma restauração em andamento; restauração que falha nunca vira banco vazio) e `a29ae92` (o teste da saída do `run` passa a exercitar o `run`). Estão na #4 pelo merge local `8fea28b`. Olhar com atenção: `withDataDirLock` e `swapIn`, em `storage/journal.ts`.
- **PR #4, novos:** `a915463` (cota para cancelar), `865f7c5` (alerta 8), `8e574d4` (estilo do painel), `139d92b` com `71b1cf2` (guardas de credencial). Os dois últimos só valem juntos.
- **Merge `a909e99`:** confira os cinco conflitos com `git show --remerge-diff a909e99`.

**Confira com atenção:**
- `storage/leftovers.ts` (5A): apaga arquivos do diretório de dados (só a pedido). Veja as condições antes de cada `unlinkSync`.
- `storage/journal.ts` (5A): o backup segura o banco com exclusividade do preparo à limpeza.
- `chat/rateLimit.ts` (5B): os limites do chat não podem ter mudado.
- As três guardas de credencial (5B): falso positivo recusa um changeset ou um envio a modelo.

### 7.7 PD-20: restauração do journal (2026-12-29, commits locais, sem push)

- **PR #3:** `446334a` (correção), `8efb849` (testes), `e8b1d9b` (ADR 0007, ainda proposta). **PR #4:** os mesmos, pelo merge local `dbb56ed`, sem conflito.
- **O que muda:** ADR 0007, item 12. Evidências e riscos: [plano §0.12](plano-conclusao.md). Procedimentos: runbook, seção 4.

**Confira com atenção, em `storage/journal.ts`:**
- `settlePendingRestore` e `databaseInPlace`: únicos pontos que decidem se um banco é aceito com restauração pendente.
- `swapIn`: ordem da troca, trava no POSIX e as condições para desfazer.
- `clearSpentSidecars` e `discardCopy`: apagam arquivos. Veja o que provam antes.
- `restoreDatabase`: quando o marcador sai depois de uma falha (`pending.trusted`).
- Mudança de uso: pasta com `.restore-pending` vazio, criada por `a3653f5`, agora é recusada até restaurar de novo.
