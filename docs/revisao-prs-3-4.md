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
