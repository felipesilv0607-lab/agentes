# Agente.s — Matriz única de requisitos (2026-12-18)

**Natureza:** consolidação documental redigida pelo mesmo modelo que implementou o código. Não aceita ADR nem autoriza implementação. Estados com evidência **local** (Windows 11, Node 24.15.0, Docker Desktop 29.9.2), salvo menção ao CI remoto. Base: `feat/block-5a` (redação original sobre `33168b0`, 2026-12-18; **atualizada em 2026-12-19**: último commit de código `0b4a87a`; nada enviado ao remoto). Plano: [`plano-conclusao.md`](plano-conclusao.md).

Estados: IMPLEMENTADO, TESTADO, VERIFICADO, DOCUMENTADO, PENDENTE, HIPÓTESE, BLOQUEADO, NÃO EXECUTADO. "Humana" = depende de decisão ou autorização humana.

Regressão local de 2026-12-18 (registro histórico; sobre `c595921`, mesma árvore de código de `33168b0`): réplica do CI **23/23**; scripts 166 aprovados + 2 pulados (link simbólico de arquivo, Windows); scope-check 61; orquestrador 284; runtime 220 + 1 pulado (mesmo motivo); publisher 30; dashboard 77; `test:sandbox` 13/13; `npm audit` 0 (dashboard e runtime). Ensaio integrado local: 15/15.

Regressão local depois da correção do Publisher (2026-12-19, sobre `0b4a87a`): réplica do CI **23/23**; Publisher **50/50** (eram 30; +20 de `canonical.test.ts`); demais contagens iguais às de cima; `test:sandbox` **13/13** (Docker, 2026-12-19T00:07:46Z); `npm audit` 0; G3 67/67 nas duas camadas (inalterado). **CI remoto (2026-12-19):** run `50422576393` (PR #3, `ba1aa10`, `pull_request`) com sucesso: scripts 168/168, runtime 221/221, orquestrador 284/284, publisher 50/50, dashboard 77/77, 0 pulados, `npm audit` 0, `scope-checker-tests` 61/61, `build-pages-artifact` sem cache e sem envio, `deploy` ignorado. Repetida na auditoria de 2026-12-19 sobre `58b0804`: réplica **23/23** com as mesmas contagens, `test:sandbox` **13/13** (2026-12-19T00:39:59Z), `npm audit` 0, G3 67/67. Os 3 testes pulados no Windows (link simbólico de arquivo, `EPERM`) rodaram num contêiner Linux na revisão por IA (41/41); no CI remoto, ainda não *(atualização: rodaram no CI remoto na run `50422576393`, 0 pulados)*.

## Núcleo, chat e observabilidade

| ID | Requisito | ADR | Componente | Estado | Teste | Resultado | Critério de aceitação | Pendência | Humana |
|---|---|---|---|---|---|---|---|---|---|
| RQ-01 | Catálogo neutro único dos nove agentes, adaptadores gerados | 0001 | `packages/agent-catalog`, `generate-agent-adapters.mjs` | TESTADO | `agent-catalog.test.mjs`, `--check` | OK (10 adaptadores idênticos) | Paridade exata | — | — |
| RQ-02 | Contratos versionados e estritos (status 2.0, eventos, chat 1.0, snapshot público) | 0002, 0003 | `packages/contracts` | TESTADO | `contracts-package`, `observability-contracts`, `chat-contract` | OK | Contrato recusa campo desconhecido | — | — |
| RQ-03 | Runtime local só em loopback, tokens de leitura e escrita separados, comparação em tempo constante | 0001, 0003 K9/K10 | `apps/runtime/src/http`, `config.ts` | TESTADO + VERIFICADO (ensaio) | `server.test.ts`, `chatHttp.test.ts` | OK; 401/403 no ensaio | Sem token → 401; leitura não escreve → 403 | Exposição em rede não suportada | Bloco 7 |
| RQ-04 | Event Store append-only, validado, com capacidade e falha fechada | 0002, 0003 A3 | `events/eventStore.ts` | TESTADO (memória) | `eventStore.test.ts` | OK | Nada descartado em silêncio | Persistência | Bloco 7 (motor) |
| RQ-05 | SSE com reconexão e eventos de chat só para o token de escrita | 0002, 0003 | `http/server.ts`, dashboard `sse.ts` | TESTADO + VERIFICADO (ensaio) | `apps/runtime/test/server.test.ts` (SSE: snapshot/heartbeat, limite → 503, cliente lento desconectado), `apps/runtime/test/chatHttp.test.ts` (V20: eventos de chat só com token de escrita; remoção do assinante ao fechar), `apps/dashboard/test/integration.test.ts` (reconexão contra o runtime real: queda e retorno), `apps/dashboard/test/observability.test.ts` (leitor SSE; eventos de chat ignorados no painel). *(Corrigido em 2026-12-21, F6: antes citava `status.test.ts`, que só conta streams, e `observability.test.ts` sem pacote; não existe `apps/runtime/test/observability.test.ts`.)* | OK; `chat.message`/`task.updated` no ensaio | Eventos em tempo real | — | — |
| RQ-06 | Orquestrador determinístico, sem execução, com restrições de somente leitura | 0003 (H1, K2–K6, L-1..L-7) | `packages/orchestrator` | TESTADO | `matrix.test.ts`, `properties.test.ts` (284) | OK; restrição `no-code-changes` no ensaio | Plano nunca executável | Variações de vocabulário (L-7) | — |
| RQ-07 | Chat 5A atrás de flag desligada por padrão; tarefas só `planned`/`cancelled` | 0003 | `chat/**`, `tasks/**` | TESTADO + VERIFICADO | `chatCore`, `chatHttp` | OK; estado `planned` no ensaio | Nenhuma rota de aprovação/execução | Revisão humana; o 5A **não** está na PR #1 (só Blocos 1–4) e precisa de PR própria | Sim |
| RQ-08 | Model Gateway desligado por padrão, segredos em `Secret`, sem uso pelo chat | 0001 | `models/**` | TESTADO | `models.test.ts` | OK | Nenhuma chamada sem `AGENTES_MODEL_GATEWAY_ENABLED=true` | Z9 (provedores) | Sim |
| RQ-09 | Publisher: lista de permissão, conteúdo venenoso, recusa token de escrita e eventos de planejamento | 0002, 0003 K10 §12.2 | `apps/publisher` | TESTADO | 30 testes até `231e100`; **50** desde `0b4a87a` (inclui `canonical.test.ts`, RV-B-L1) | OK (réplica 23/23 sobre `0b4a87a`) | Falha fechada; só o DTO validado e reserializado na forma canônica é gravado; JSON não canônico recusado | Recusa de eventos de execução (SR-6) | 5B |
| RQ-10 | Dashboard DEMO/LOCAL/PUBLICADO com CSP e bundle sem token/loopback | 0002, H6 | `apps/dashboard` | TESTADO | 77 testes, `check-bundle`, CSP | OK (inclusive no build de `build-pages-artifact`) | CSP sem `unsafe-*`; chat nunca no Pages | — | — |
| RQ-11 | Histórico de conversas | 0003 | `chat/conversationStore.ts` | IMPLEMENTADO (memória) + VERIFICADO (ensaio) | `chatCore.test.ts` | OK | Disponível após reinício | Persistência | Bloco 7 |

## Governança e permissões

| ID | Requisito | ADR | Componente | Estado | Teste | Resultado | Critério de aceitação | Pendência | Humana |
|---|---|---|---|---|---|---|---|---|---|
| RQ-20 | Fonte única de governança (G2) | 0005 | `packages/agent-catalog/src/governance.ts` | TESTADO | `governance.test.mjs` | OK | Motor e verificador iguais | Aceite G1 | Sim |
| RQ-21 | Escrita por lista explícita para coordinator/developer (G3, 65 caminhos) | 0005 | catálogo, motor, verificador | VERIFICADO (ratificada) | script G3 (duas camadas) | 65/65 na árvore de `c595921`; **67/67** depois de `ef6ea92`, porque os dois documentos novos (`docs/plano-conclusao.md`, `docs/matriz-requisitos.md`) caem no glob `docs/**` já ratificado; globs, catálogo, governança e motor inalterados; orquestrador negado | Nenhum glob novo | Estes dois documentos são graváveis por coordinator/developer/documentation-engineer; movê-los para `docs/architecture/**` (governança) é decisão humana | Sim |
| RQ-22 | `.github/**` restrito: violação sem concessão (G4) | 0005 | motor, `agent-scope-check.mjs` | TESTADO | `agent-scope-check.test.mjs` | OK | Código 1 sem concessão | Concessão por tarefa (A4) | 5B |
| RQ-23 | `docs/architecture/**` como governança (G7) | 0005 | governança | IMPLEMENTADO | `governance.test.mjs` | OK | — | — | — |
| RQ-24 | `.lfsconfig`/`.husky` na governança (G8) | 0005 | governança | TESTADO | 16 casos | OK | — | — | — |
| RQ-25 | Leitura por papel (G5) | 0005 P3 | catálogo/motor | PENDENTE | — | — | Leitura negada fora do escopo, em toda ação | Matriz G5 | Sim |
| RQ-26 | Escrita do qa em `apps/*/test/**` (Z5) | 0005, 0004 | catálogo | BLOQUEADO | — | — | — | Depende de P1 remoto + L6 | Sim |
| RQ-27 | Guarda estática de E/S do runtime (detector, não barreira) | 0005 G-05 | `ioBoundary.test.ts` | TESTADO | 4 testes + controle negativo | OK | Toda capacidade nova listada | — | — |
| RQ-28 | Catálogo lido só de `agents.json`/`instructions/<id>.md`, sem link/hardlink (V-I10/R-06) | 0006 §8, 0001 R-06 | `apps/runtime/src/catalog.ts` | TESTADO | `governanceCatalog.test.ts` (8 + 1 pulado), mutações 7/8 | OK | Hardlink e junction recusados | Corrida de três trocas (Baixa) | Sim (opção B) |
| RQ-29 | CODEOWNERS | 0005 P2 | `.github/CODEOWNERS` (não existe) | DOCUMENTADO (proposta) | — | — | Exigência só com 2º revisor | 2º revisor humano | Sim |

## CI e publicação

| ID | Requisito | ADR | Componente | Estado | Teste | Resultado | Critério de aceitação | Pendência | Humana |
|---|---|---|---|---|---|---|---|---|---|
| RQ-40 | Testes do verificador sem duplicata (M3) | 0005 | `deploy.yml` | IMPLEMENTADO local → **VERIFICADO no CI remoto** (2026-12-19) | réplica 23/23; verificação estrutural; run `50422576393` | OK local; OK remoto (`scope-checker-tests` 61/61; sem duplicata no `verify-and-build`) | Execução remota verde | — (registro anterior: "CI remoto") | Sim (push, autorizado em 2026-12-19) |
| RQ-41 | Artefato publicado separado dos testes (P1 (CI); não confundir com P1 "fonte única", RQ-20) | 0005 | `deploy.yml` (`build-pages-artifact`) | IMPLEMENTADO local → **VERIFICADO no CI remoto em `pull_request`** (2026-12-19) | réplica (4 etapas do artefato); run `50422576393` | OK local; OK remoto (sem cache, sem testes, envio pulado, `deploy` ignorado) | Execução remota: sem cache, sem testes, envio só fora de PR | Evento `push` na `main` (envio e deploy, depois de merge); check obrigatório | Sim |
| RQ-42 | Auditoria de dependências sem alta/crítica | SECURITY-BASELINE §4 | `npm audit` | TESTADO local | `npm audit` | 0 (Vite 6.4.6, `c595921`); **0 no CI remoto** (run `50422576393`, dashboard e runtime) | 0 altas/críticas no CI | — (registro anterior: "CI remoto") | — |
| RQ-43 | Deploy só da `main`, HEAD atual, permissões mínimas | 0002 | job `deploy` | TESTADO (remoto antes de P1; act) | execuções remotas até 2026-12-15; run `50422576393` (`deploy` ignorado em `pull_request`) | OK antes de P1; exclusão em `pull_request` OK depois de P1 | Igual depois de P1 | Deploy real depois de P1 (evento `push` na `main`, depois de merge) | Sim |
| RQ-44 | Proteção da `main` (Política A) | — | GitHub | VERIFICADO (API, 2026-12-18) | leitura da API | 1 aprovação, 2 checks, admins | — | 2º revisor humano | Sim |

## Execução controlada e sandbox (Blocos 5B e 6)

| ID | Requisito | ADR | Componente | Estado | Teste | Resultado | Critério de aceitação | Pendência | Humana |
|---|---|---|---|---|---|---|---|---|---|
| RQ-60 | Isolamento de rede, sem host, sem `.git`, sem socket, sem privilégios (I01–I04, I11–I13) | 0006 | `sandbox/dockerRunner.ts` | TESTADO | `test:sandbox` | 13/13 | — | Aceite da ADR 0006 | Sim |
| RQ-61 | Limites de memória, processos, disco, tempo (I14–I17) | 0006 | idem | TESTADO | idem | OK | — | — | — |
| RQ-62 | Links, hardlinks, especiais, nomes reservados, TOCTOU (I05–I10) | 0006 | `tar.ts`, coleta | TESTADO | `sandboxTar`, `sandbox.toctou.ts` | OK | — | — | — |
| RQ-63 | Cancelamento, reinício, órfãos (I18–I20) | 0004 SR-4/SR-5 | Execution Coordinator (não existe) | BLOQUEADO (órfãos na inicialização: TESTADO) | — | — | I18–I20 verdes | 5B-8 | Sim |
| RQ-64 | Validator do changeset (I21–I24) | 0006 D10 | `workspace/changeset.ts` | TESTADO | `workspace.test.ts`, Docker | OK | — | — | — |
| RQ-65 | Aprovação humana de uso único com hash canônico (I25–I26) | 0006 D11, 0004 Z21/Z22 | `approval/approvalService.ts` | TESTADO (unidade; sem rota) | `approval.test.ts` | OK | Hash com digest e comandos; código no terminal | Z21/Z22 não implementados; autenticação do aprovador | Sim |
| RQ-66 | Permission Engine em toda ação (I27) | 0004 SR-2 | Tool Registry (não existe) | BLOQUEADO | estático parcial | — | Dinâmico verde | 5B-4 | Sim |
| RQ-67 | Nenhum conteúdo em eventos/logs (I28) | 0004 SR-6 | eventos de execução (não existem) | BLOQUEADO | — | — | Varredura sem conteúdo | 5B-1/5B-12 | Sim |
| RQ-68 | Patch aplicado manualmente (I29, Z13) | 0004 A3 | Review & Apply (não existe) | BLOQUEADO | — | — | Runtime nunca escreve no repositório | 5B-11 | Sim |
| RQ-69 | Laço em processo filho sem tokens; workspace só do usuário do runtime (Z19/Z24) | 0004 R9 | — | DOCUMENTADO (diretriz) | — | — | Teste de ambiente do filho | 5B-6 | Sim |
| RQ-70 | Imagem mínima própria (Z15) | 0006 §5 | — | PENDENTE | — | — | Sem ferramentas de rede, por digest | Download/build não autorizados | Sim |
| RQ-71 | Execução real | 0004 S20 | — | BLOQUEADO | — | — | Portão SR-8 (revisão humana) | ADRs, 5B completo | Sim |

## Persistência e produção (Bloco 7)

| ID | Requisito | ADR | Componente | Estado | Teste | Resultado | Critério de aceitação | Pendência | Humana |
|---|---|---|---|---|---|---|---|---|---|
| RQ-80 | Event Store persistente com integridade | (nova ADR do Bloco 7) | — | NÃO EXECUTADO | — | — | Recuperação após reinício sem perda | Motor | Sim |
| RQ-81 | Migrações, backup e restauração testados | idem | — | NÃO EXECUTADO | — | — | Restauração verificada | — | Sim |
| RQ-82 | Segredos fora do repositório, rotação | SECURITY-BASELINE | — | PARCIAL (sem segredos no repositório; varredura no diff) | varredura | OK | Cofre do SO | — | Sim |
| RQ-83 | Configuração e exposição de produção (TLS, usuário real) | idem | — | NÃO EXECUTADO | — | — | Revisão de segurança humana | — | Sim |

## Revisão independente de 2026-12-18 (Fase 2)

Dois subagentes isolados, somente leitura, sobre `c595921` (provas em diretório temporário; contêineres sem rede e sem montagem do host). **Não equivale a revisão humana.** Nenhum achado crítico ou alto. **Nenhuma correção foi aplicada:** todas tocam arquivos de governança e exigem autorização específica.

> Atualização de 2026-12-19: RV-B-L1 foi corrigido em `0b4a87a`, com autorização expressa (detalhe na linha do achado). Os demais achados continuam sem correção e dependem de autorização própria.

| ID | Sev. | Achado | Prova | Requisito / ADR | Correção mínima proposta |
|---|---|---|---|---|---|
| RV-B-M1 | Média (latente) | `createWorkspace` grava os blobs no disco e devolve só `{dir, manifest}`; o único fluxo de referência (`sandbox.docker.ts`) monta o tar de entrada lendo o disco — mesma classe de V-I10 | Plausível (leitura do código) | RQ-63, ADR 0006 §8 ("tar de entrada dos objetos Git em memória"), 5B-9 | Exportar o tar direto dos objetos Git (`readBlobs`), sem disco; no mínimo conferir o SHA-256 de cada arquivo contra o manifesto |
| RV-B-M2 | Média (antes de habilitar) | Hash da aprovação não cobre digest da imagem, argv exato, `maxOutputBytes`, limites de leitura e do changeset; nada liga `SandboxRequest` a uma aprovação consumida; tetos da aprovação (4 CPU / 8 GiB) ≠ do runner (8 / 16 GiB); `restrictedGrants` aceita `**` | Plausível | RQ-65, ADR 0004 S1/Z21, 5B-3 | Ampliar `ApprovalRequest`; `runInSandbox` exige aprovação consumida; validador de limites único; concessões só dentro de `RESTRICTED_WRITE_GLOBS` |
| RV-B-L1 | Baixa | **Publisher:** snapshot com chave JSON duplicada e escapes `\u` passa pela validação (último valor vence) e pela varredura (feita no texto cru) e é copiado cru para o repositório de dados | **PROVADO** (`published contains smuggled payload: true`) | RQ-09, ADR 0002, `docs/public-snapshots.md` | Publicar só o DTO reserializado (ou exigir texto canônico) em `storeSnapshot` e `publishToDataRepo`. **Prioridade: é o único achado com efeito no fluxo atual** (controle restante: revisão humana do `git diff` do repositório de dados). **CORRIGIDO em `0b4a87a` (2026-12-19), por autorização expressa:** `canonicalSnapshot` valida com o parser estrito, reserializa o DTO e exige texto idêntico à forma canônica; `storeSnapshot` e `publishToDataRepo` gravam, calculam o hash e varrem só o texto canônico. Evidência: prova de ataque no código antigo → `PUBLICADO; contém payload: true`; no novo → recusado nos dois caminhos; mutantes detectados (7 falhas); Publisher 50/50; réplica 23/23; Docker 13/13; revisão por IA sem crítico/alto/médio (não humana). Residual Baixo: `storeSnapshot` não executa a varredura nem valida o formato dos ids do catálogo por conta própria (depende dos dois chamadores, que varrem o mesmo texto canônico) |
| RV-B-L2 | Baixa | Agente força `engine-failed` (arquivo/diretório `chmod 000`) ou `timeout` falso (`exit 137`) | **PROVADO** no runner real | RQ-61, ADR 0006 D5/D6 | `chmod -R u+rwX` depois do `kill -9 -1`; código 70 → `invalid-output`; trailer indicando se o `timeout` do wrapper disparou |
| RV-B-L3 | Baixa | Cliente Docker lê `%USERPROFILE%\.docker\config.json`; `proxies` ali seriam injetados no ambiente do contêiner (contradiz I11–I13) | Plausível (configuração atual sem `proxies`) | RQ-60, ADR 0006 D4 | `DOCKER_CONFIG` apontando para diretório vazio do runtime |
| RV-B-L4 / RV-A-L5 | Baixa | Testes de regressão de código protegido são graváveis (`server`, `chatHttp`, `chatCore`, `models`, `catalog`, `config`, `eventStore` por coordinator/developer; testes de contrato por qa) | Leitura + sonda do motor | RQ-21, ADR 0005 | Pôr esses testes na governança ou exigir revisão de segurança (decisão humana); coordinator = developer em escrita (separação de funções) |
| RV-A-L1 | Baixa | `readDeny` não cobre `*.ppk`, `.pypirc`, `.htpasswd`, `*.tfstate`, `.config/gh/**`, `.vault-token`, `.yarnrc*`, `.envrc`, `.dockercfg` | **PROVADO** (motor responde `read-allowed`) | RQ-25, ADR 0005 G-03 | Ampliar `readDeny` (governança) |
| RV-A-L2 | Baixa (latente) | `unsafePathReason` aceita `* ? < > \| "` e segmento iniciado por `-` | **PROVADO** | ADR 0004 (executor usa `decision.path`), 5B-4 | Recusar esses caracteres e `-` inicial |
| RV-A-L3 | Baixa | Caracteres bidi/formatação aceitos em caminhos (falsificação visual na tela de aprovação) | **PROVADO** | 5B-10 | Segmentos só ASCII ou recusar `\p{Cf}` |
| RV-A-L4 | Baixa (latente) | Exclusões `!` do `writeScope` comparadas com caixa (hoje coberto pela governança, que ignora caixa) | **PROVADO** | ADR 0005 P2 | Parte de negação com `ignoreCase` |
| RV-A-L6 | Baixa | Heurística do `contentGuard` contornável (escapes JSON, UNC, base64) | **PROVADO** | RQ-08 (defesa em profundidade) | Normalizar antes de comparar; controle real é não enviar conteúdo do repositório |
| RV-A-I1 | Info | Orquestrador não é fronteira de segurança (`d-e-p-l-o-y`, cirílico) | **PROVADO** | ADR 0003 §7 | Manter a imposição no motor/executor (já é o desenho) |
| RV-A-I2 | Info | Aviso de governança não dispara por nome de arquivo (`AGENTS.md`) | **PROVADO** (conforme especificação) | ADR 0003 | Acrescentar nomes de arquivos ao vocabulário |
| RV-A-I3 | Info | Token de leitura é string simples na configuração congelada (escrita já usa `Secret`) | **PROVADO** (`JSON.stringify(config)`) | RQ-03 | Envolver em `Secret` |
| RV-A-I4 | Info | Event Store em memória: reserva de planejamento esgota em ~45 min de uso contínuo → 503 até reiniciar (falha fechada) | Cálculo | RQ-04, Bloco 7 | Persistência/compactação no Bloco 7 |
| RV-B-I1 | Info | `build-pages-artifact` não é check obrigatório | Leitura | RQ-41 | Decisão humana (proteção) |
| RV-B-I2 | Info | `git` resolvido pelo PATH (plantio no cwd **não** reproduziu no Node 24.15) | **PROVADO** (negativo) | ADR 0006 D6 | Caminho absoluto como no cliente Docker |
| RV-B-I3 | Info | `removeOrphanSandboxes` não tem chamador e removeria sandbox de outra instância | Leitura | RQ-63 (I18/I20) | Ligar na inicialização com identificador de instância (5B-8) |

**Verificado como sólido pelos revisores (resumo):** HTTP/autenticação (Host/Origin, 401/403, pré-voo, cabeçalhos duplicados, caminhos não canônicos, limites, SSE escapado, tokens por `timingSafeEqual`); Permission Engine (negação por padrão, leitura única de propriedades, `..`, ADS, nomes curtos, `.git`, dispositivos, `node_modules`, `.env*`; publicar/executar/rede/modelo sempre negados); orquestrador puro, sem passo executável; ciclo de tarefas só `planned`/`cancelled`; Model Gateway desligado, endpoints fixos, sem redirecionamento, sem rota; nenhum `eval`/`Function`/`import()` dinâmico; `child_process` só no runner Docker e no `gitTree` (fora do grafo de produção); perfil do contêiner e enquadramento por nonce; leitor de tar estrito; changeset sem `fs`; aprovação de uso único; workflow (permissões, SHA, cache, forks, checks obrigatórios); dashboard (sem `innerHTML`/`eval`, CSP, tokens só no servidor, proxy com lista fechada). I18–I20 e I27–I29 confirmados **não implementados**; a "remoção de órfãos testada" cobre a função, não a ligação.
