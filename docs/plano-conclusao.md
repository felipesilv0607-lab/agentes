# Agente.s — Plano de conclusão e prontidão (2026-12-18)

**Natureza:** documento de planejamento redigido pelo mesmo modelo que implementou o código. **Não é decisão, não aceita nenhuma ADR e não autoriza implementação.** As ADRs 0004, 0005 e 0006 continuam **propostas**. *(Atualização de 2026-12-23: a ADR 0004 rev. 2 foi ACEITA por Felipe, com a S20 atrás de portão próprio, fechado; ver §0.2. As ADRs 0005, 0006 e 0007 continuam propostas. O texto original desta frase é preservado como registro histórico.)* Cada etapa abaixo exige autorização humana própria (Z20).

Legenda: **IMPLEMENTADO** (código existe), **TESTADO** (teste automatizado com evidência local), **VERIFICADO** (conferido por procedimento reproduzível), **DOCUMENTADO**, **PENDENTE**, **HIPÓTESE**, **BLOQUEADO** (depende de decisão ou de outra etapa), **NÃO EXECUTADO**. "Local" nunca significa CI remoto.

Base: `feat/block-5a`. Redação original sobre `33168b0` (2026-12-18). **Atualizado em 2026-12-19:** último commit de código `0b4a87a` (correção do Publisher, RV-B-L1); documentação em `0e4f1bb`, `58b0804` e na correção documental F2/F3/F4/F8 da auditoria de 2026-12-19; nada enviado ao remoto. **Atualizado em 2026-12-21 (D-A):** a frase anterior deixou de valer no mesmo dia — `feat/block-5a` foi enviada (`ba1aa10`), a PR #3 (rascunho) foi aberta e a run `50422576393` teve sucesso no `pull_request`; commits posteriores a `ba1aa10` continuam só locais. ADR 0004 rev. 2 na branch `docs/adr-0004-rev2` (`0536cf0`, mais a atualização de R10 de 2026-12-19). Matriz de requisitos: [`matriz-requisitos.md`](matriz-requisitos.md).

> **Estado vigente e plano único: [§0.12](#012-finalização-estado-atual-e-plano-único-2026-12-28--s20-continua-fechada).** O restante é histórico.

## 0. Registro central de continuidade — atualização de 2026-12-23

Missão de conclusão integral (comando do usuário de 2026-12-23). Commits em `feat/block-5a`, enviados por avanço rápido (sem force) em 2026-12-23: `a8ed694` (RV-A-I3 token de leitura em `Secret`; RV-B-I2 git por caminho absoluto; SR-6 Publisher recusa todo o espaço `agentes:`), `97e4dc3` (RV-A-L1: `apps/runtime/src/**` e `state/**` fora da escrita do developer/coordinator; checker de escopo com as mesmas regras de caminho do motor, inclusive nomes curtos 8.3; readDeny ampliado), `dec4186` (RV-B-L2 indicador de tempo-limite do PID 1, RV-B-L3 `--config` isolado, recusa de imagem com `VOLUME`), `5857efd` + `c52e57c` (Bloco 7 e ADR 0007 **proposta**), `3427fc7` (readDeny de Terraform e do banco local), `2275728` (Yama conferido pelo PID 1 do wrapper, exit 74), `8fe4ff6` (revisão adversarial do Bloco 7: 1 Alta, 2 Médias e 2 Baixas corrigidas).

Evidência local (Windows 11, Node 24.15, Docker 29.9.2) sobre `8fe4ff6`: runtime 251 + 1 pulado; scripts 229; scope 62; orquestrador 284; publisher 50; dashboard 77 + build + CSP + check-bundle; typechecks limpos; adaptadores idênticos; `npm audit` 0 (runtime e dashboard); `test:sandbox` **15/15** no Docker real; mutação manual: 5 mortos no Estágio 1, 7 (M1–M7) e 5 (M8–M12) no Bloco 7. **CI remoto** (run `51352657554`, `push` de `8fe4ff6`): `verify-and-build` e `build-pages-artifact` com sucesso, `deploy` ignorado (não é `main`); `scope-checker-tests` **falhou** na pré-condição do teste N2 (o Git no Linux compara o ctime em segundos; a pré-condição dependia de tempo). Corrigido no teste com `core.trustctime=false`, sem mudar a asserção do verificador; resultado da run seguinte registrado na PR #3.

Revisões cruzadas por subagentes (não são revisão humana): sem achado Crítico ou Alto aberto. **Abertos:** orquestrador `matchPattern` quadrático (Baixa); mapas sem limite no Approval Service (Info); RV-B-I3 rótulo de instância (5B-8); `agents.json`, adaptadores, AI-AGENT-POLICY e ADR 0005 G3 ainda descrevem escrita do developer/coordinator em `apps/runtime/src` (o motor já recusa; alinhar o texto exige ciência humana sobre G3 ratificado); texto das conversas em claro no disco com o Bloco 7 ligado (decisão humana).

### 0.1 Adendo de continuidade (2026-12-23, tarde) — frentes executadas

Commits (`feat/block-5a`, depois de `6595cf2`): `41b2ba4` Approval Service limitado + RV-B-I3; `8b4bca1` avisos do dashboard; `11ad6b5` governança do lint e da varredura; `3e0f396` ESLint; `9eb4229` CI (varredura de segredos, lint, CodeQL, F7, Dependabot); e os commits seguintes desta seção (correções da revisão cruzada, contrato de execução do 5B, dossiê e ADR 0007 §6–§8).

| Frente | Resultado |
|---|---|
| A — Segurança/sandbox | RV-B-I3 corrigido; limpeza de órfãos só de parados com idade mínima (B1); Docker real 16/16 |
| B — Governança/ADRs | ESLint, varredura de segredos e guarda do contrato de execução na governança; proposta de alinhamento do texto de G3 (dossiê do 5B, seção 10) — **ciência humana** |
| C — Persistência | Análise de criptografia em repouso e de retenção (ADR 0007, §7–§8) — **decisão humana**; persistência segue opcional e desligada por padrão |
| D — Dashboard | Avisos de reinício/capacidade não afirmam perda de histórico persistido (bug 2 da auditoria) |
| E — Backend | Approval Service: 1 por tarefa (sem caixa), capacidade 64, relógio monotônico, aposentadas limitadas |
| F — Qualidade | Lint inexistente → ESLint (promessas, hooks, eval, ==) em todo TypeScript, `--no-inline-config`, zero avisos; mutação 9/9 mortos nesta etapa |
| G — CI/supply chain | Varredura de segredos (árvore + histórico; leitura por objeto, UTF-16, linhas longas); CodeQL `security-extended` (job próprio com `security-events: write`); F7; Dependabot. A varredura e a proteção de push do GitHub já estavam ativas no repositório |
| H — Documentação | Este registro, matriz (RQ-63/65/69, RV-B-I3), ADR 0007 §6–§8 |
| I — Preparação do 5B | `docs/architecture/bloco-5b-preparacao.md` (recomendação sobre a ADR 0004, arquitetura, estados, vínculo da aprovação, processo filho, orçamentos, falhas, testes, matriz de ameaças T1–T12) e contrato executável sem consumidor `packages/contracts/src/execution.ts` (6 testes) |
| J — Auditoria | Auditoria funcional ponta a ponta (subagente): fluxo de chat, SSE, REST (400–429), idempotência, cancelamento e persistência com encerramento forçado comprovados; Agent Engine, aprovações por HTTP e execução **não existem** (ADR 0004) |

**Auditoria funcional — bugs:** (1) Média, capacidade esgota de vez com persistência → proposta de retenção (ADR 0007 §8, decisão humana); (2) Média, aviso de histórico perdido → **corrigido**; (3) Baixa, limite de taxa zera ao reiniciar → registrado; (4) Baixa, requisições recusadas consomem o balde → registrado (comportamento documentado). Além disso, 409 é inalcançável hoje (só existem `planned`/`cancelled`) e o build DEMO publicado não tem chat (decisão H6).

**Revisão cruzada de `6595cf2..9eb4229`** (subagente): sem Crítica/Alta; M1 (varredura deixava passar linha longa, UTF-16, NUL e nomes `1:x`) e B1–B3, B5 **corrigidos** com testes; B4 (capacidade das aprovações como negação de serviço) depende da rota de aprovação: requisito registrado (sessão autenticada e cota por aprovador, SR-1). Limites documentados da varredura: segredo codificado ou quebrado em linhas.

**Orquestrador `matchPattern` (Baixa, aberto desde a revisão de 2026-12-23): medido e encerrado sem mudança.** Pior caso no limite de texto (4000 caracteres, 2000 artigos): mínimo de 7 execuções ≈ 3 / 6 / 17 ms para 500 / 1000 / 2000 tokens, quase linear e abaixo do limite V08 de 50 ms; um teto de artigos ignorados foi experimentado e **revertido** por não alterar o custo.

**CI remoto desta etapa:** run `51369375507` (`07cf461`) e run `51370316067` (`f88471e`, ESLint 10.17.0 + react-hooks 7.1.1, porque o 9.39.5 foi marcado descontinuado pelo npm) **verdes** em todos os jobs: repositório 181, runtime 257, orquestrador 284, publisher 50, dashboard 77, scope 62, lint, CodeQL `security-extended` (0 alertas abertos), varredura de segredos da árvore (249 arquivos) e do histórico, `npm audit` 0, check-bundle DEMO e publicado. `deploy` pulado (só na main).

**Lição de processo:** `9eb4229` foi enviado antes de terminar a suíte completa de scripts; a run `51365987590` falhou (nome da lista de permissões casava o readDeny), corrigido em `a9063af`. Desde então, só envio depois da suíte completa local.

**Decisões humanas preparadas (nenhuma tomada pelo agente):** aceite das ADRs 0004 (recomendação: aceitar a rev. 2 com a S20 atrás de portão), 0005, 0006, 0007; criptografia em repouso (recomendação: B agora, C depois); retenção (recomendação: compactação offline); alinhamento textual de G3 (recomendação: alternativa A); revisão humana das PRs.

**Bloqueios reais (não contornáveis pelo agente):** revisão humana das PRs #1 e #3 (proteção de branch); aceite das ADRs 0004, 0005, 0006 e 0007 (propostas); o Bloco 5B continua BLOQUEADO POR DECISÃO (Z20 e ADR 0004 não aceita): nenhuma rota de aprovação ou execução foi criada; execução real e provedores continuam desligados.

### 0.2 Adendo 2 (2026-12-23, noite) — ADR 0004 rev. 2 ACEITA; Bloco 5B implementado com a S20 FECHADA

**Decisão humana registrada:** "ACEITO A ADR-0004 REV.2, COM A S20 ATRÁS DE UM PORTÃO PRÓPRIO." (Felipe, 2026-12-23). Texto aceito: blob `ab4946d` (SHA-256 `b2efd223…7a83`), conferido idêntico depois do merge (`8012f83`); registro na ADR, seção R11 (`1f0af97`). **O aceite não autoriza execução real**: a S20 continua atrás do portão `S20_GATE = { realExecution: false }` (literal, congelado, sem ambiente). Abrir o portão exige autorização específica posterior e a SR-8 (revisão humana de segurança).

Branch `feat/block-5b` (a partir de `c216307`): `8012f83` merge da rev. 2 · `1f0af97` aceite · `2ae85d5` 5B.3 vínculo · `2b8fe3b` runtime 5B.1–5B.7 · `c561e4b` guardas · `67779fb` teste PEM · `9e52ef7` achados das revisões · `cf38273` proxy · `3d5cbe9` dashboard.

| Etapa | Estado | Evidência |
| --- | --- | --- |
| 5B.1 ciclo de vida | IMPLEMENTADO E VALIDADO (sem persistência: SR-5 por construção) | `executionCoordinator.test.ts` |
| 5B.2 Execution Coordinator | IMPLEMENTADO E VALIDADO (componente do runtime, não um 10º agente) | idem, `executionHttp.test.ts` |
| 5B.3 aprovação vinculada (11 campos, código Z22 no terminal, uso único) | IMPLEMENTADO E VALIDADO | `approval.test.ts`, réplica/troca/hash/5 tentativas/concorrência |
| 5B.4 processo filho sem tokens | IMPLEMENTADO E VALIDADO no Windows (processos reais); **sem `--permission` nem Job Object (M3, bloqueante da S20)** | `executionLoop.test.ts` |
| 5B.5 orçamentos Z23 | IMPLEMENTADO E VALIDADO (valores da diretriz, sem invenção; tokens = zero até Z9) | coordinator + approval |
| 5B.6 sandbox | PARCIAL: porta `SandboxPort` e cobrança de rodada testadas com sandbox falso; **produção sem sandbox (Z15)**; cliente Docker inalcançável (F5); rodada sem abort (M1, bloqueante da S20) | coordinator; F5 |
| 5B.7 chat/dashboard | IMPLEMENTADO E VALIDADO atrás de `AGENTES_RUNTIME_EXECUTION_ENABLED` (desligado) no runtime e no proxy; hash recalculado no navegador | `executionHttp.test.ts`, `apps/dashboard/test/execution.test.ts` |
| S20 execução real | **BLOQUEADO POR DECISÃO** (portão fechado; sem lançador, sandbox nem comandos em produção) | `executionGate.test.ts`, 423 no runtime real |

Evidência local (Windows 11, Node 24.15) sobre `3d5cbe9`: runtime 287 + 1 pulado; scripts 241 + 2 pulados; dashboard 83 + build + check-bundle demo e published; typechecks limpos; lint 0; `npm audit` 0; secret-scan ok (271 arquivos). Mutação nas proteções novas: 13/13 mortos (portão, hash, código, fila de 1, motor na leitura, ambiente, limite de linha, Docker alcançável, teto de tokens, cobrança de chamada, tarefa cancelada, fila de mensagens, saída na fila).

Revisões cruzadas por subagentes (NÃO são revisão humana): sem achado Crítico ou Alto. Corrigidos: saída do filho fora da fila (Média), inundação de mensagens (Média, +256 MiB reproduzido), cadeia rejeitada, comentário do ambiente. **Abertos, bloqueantes para abrir a S20:** M1 rodada do sandbox sem `AbortSignal`; M3 filho Node sem `--permission`/Job Object (netos sobrevivem no Windows); `exit` antes de `close` no lançador real (plausível); validação do vínculo só na aprovação (Baixa); `recover()` não ligado em `app.ts`; guardas estáticas do portão contornáveis por reescrita (Baixa; compensadas pelo teste comportamental 423); TEMP/HOMEPATH do filho revelam o nome da pasta da conta; aprovador = sessão local constante; execuções em memória.

Continuam **pendentes de decisão humana** (não tratadas como aprovadas): ADRs 0005, 0006 e 0007; criptografia em repouso; retenção e compactação; mudança da G3; Z9 (provedores e teto de tokens); Z15 (comandos); I29 (aplicação do patch); revisão humana das PRs; liberação de produção.

### 0.3 Adendo 3 (2026-12-23, madrugada) — remediação de M1 e M3; S20 continua FECHADA

**Estado inicial** (inspeção): `feat/block-5b` em `648ba03`, igual ao remoto, árvore limpa, um worktree; sem PR do 5B (existem #1 e #3, draft, do 5A); Node v24.15.0; Docker 29.9.2; nenhum contêiner do sandbox nem processo remanescente. **Evidência REMOTA** anterior: CI `51386985627` sobre `648ba03`, todos os jobs com sucesso e deploy pulado (disparado por `workflow_dispatch`). Ela vale só para `648ba03`, NÃO para os commits abaixo. A evidência local deste adendo está separada.

**S20:** continua fechada. Nada neste adendo abre o portão, e não há flag de teste que o contorne. O portão só abre em testes que constroem o Coordinator com `{ realExecution: true }` explícito. A produção monta `S20_GATE`, `launcher: null`, `sandbox: null` e nenhum comando. A rota de aprovação responde 423 `execution-gate-closed`, coberta por `executionGate.test.ts` e `executionHttp.test.ts` no runtime real. Os bundles demo e published passaram pelo `check-bundle`, que proíbe rotas e flag de execução.

**Commits** (`648ba03..54bd40e`):
- `40517e9` M1 no runner;
- `ea825ec` M3 e parada confirmada no Coordinator;
- `7c42da7` fronteira de E/S (governança);
- `a3a5b1c` dashboard;
- `a3ed4d9` lint;
- `7050a7a` M3, achados da revisão;
- `38de475` Coordinator, achados da revisão;
- `54bd40e` M1, achados da revisão.

| Item | Antes | Depois | Evidência local |
| --- | --- | --- | --- |
| M1: cancelamento da rodada | Sem `AbortSignal`; o contêiner seguia até o tempo-limite | `docker kill` SÓ do id da execução, repetido enquanto falhar. Parada e remoção são CONFERIDAS no motor. A execução fica `running` com `stopRequested: true` até ambos confirmarem; sem confirmação em 90 s, `failed` com `sandbox-stop-unconfirmed` ou `stop-unconfirmed` (nunca "cancelada"), e a fila trava (503 `intervention-required`) até reinício. Nunca usa prune nem rótulo amplo no cancelamento | `sandboxRunner.test.ts` 20/20; `sandbox.docker.ts` 18/18 (Docker real: cancelamento com contêiner de outra instância intacto; ponta a ponta Coordinator → porta → contêiner, `cancelled` só após a confirmação) |
| Casos 1–10 do §3 | — | 1 durante a rodada; 2 concorrente com a conclusão (primeira causa vence); 3 repetido (idempotente); 4 Docker indisponível (porta lança: não confirmado); 5 Docker lento (guarda de 15 s; 90 s no Coordinator); 6 kill falha (repetido; remoção confirmada prova a parada); 7 processo vivo após o primeiro sinal (`stop-unconfirmed`); 8 reinício (`shutdown` interrompe como `failed/runtime-restarted`; `recover()` sem retomada); 9 outra instância (Docker real); 10 fim natural durante o cancelamento (resultado descartado) | coordinator 32, runner 20, Docker 18 |
| M3: filho do laço | Sem `--permission` | `--permission` com leitura SÓ dos módulos. Disco, subprocessos (também via binding), workers, addons e WASI ficam NEGADOS, o que se confirmou numa sonda com processo real. Sem subprocessos não há descendentes. Ambiente opaco, sem a conta; PATH do sistema; caminhos de leitura estritos | `executionLoop.test.ts` 8/8 |
| M3: lacunas medidas | — | O Node 24.15 **não restringe a rede** (TCP, escuta, DNS) **nem sinais e prioridade** de outros processos da conta: `process.kill` do runtime foi reproduzido pela revisão (Alta). `isolation.network` e `isolation.signals` = false, e o Coordinator recusa aprovar (423 `isolation-unavailable`, nada consumido) e recusa lançar. **O lançamento fica BLOQUEADO neste ambiente, independentemente da S20** | sonda + mutação |
| §5 validação do vínculo | Só na aprovação | `prepare` valida pelo Approval Service (orçamento, comandos, imagem). Idempotência por conversa, tarefa e agente. O hash aprovado precisa ser o visto. Réplica, troca de tarefa, expiração, 5 tentativas, consumo único e concorrência continuam cobertos | coordinator, `approval.test.ts` |
| §6 `recover()` | Não ligado | Chamado na inicialização, uma vez (memorizado). Falha é definitiva: 503 `recovery-pending`, com aviso no terminal. Nunca retoma nada. Execuções em memória: depois de reiniciar não há o que reconciliar. Com persistência (ADR 0007), o estado persistido ativo vira `failed/runtime-restarted` ("interrompida": resultado desconhecido) e pede intervenção; nunca vira concluída | coordinator |
| §7 ordem exit/close | `exit` | `close`: a última linha sempre chega antes do fim | 15 repetições com processo real |

**Revisões cruzadas** por três subagentes (NÃO são revisão humana nem aprovação): sandbox, processo e governança/recuperação. Nenhuma achou falha Crítica. Todos os achados abaixo foram reproduzidos antes da correção, quando possível, e têm teste de regressão.

- **Alta (M3), CORRIGIDA por bloqueio:** o filho pode sinalizar ou matar o runtime e processos da conta. A correção declara a lacuna e recusa lançar; o mecanismo definitivo depende da proposta abaixo.
- **Média, CORRIGIDAS:**
  - fila de tamanho 1 liberada com o filho possivelmente vivo;
  - `kill` antes de o motor iniciar o contêiner;
  - identidade da conta no PATH: o PATH foi reduzido. O resíduo de `os.userInfo`, hostname e argv está documentado.
- **Baixas, CORRIGIDAS:**
  - filho órfão por assinante reentrante;
  - `prepare` e `approve` aceitos durante o encerramento;
  - `recover()` repetível;
  - abort perdido numa janela curta;
  - idade de órfão curta: um contêiner recém-encerrado de outra instância viva era removido (reproduzido);
  - remoção não repassada ao Coordinator;
  - prazos somados acima do prazo do Coordinator;
  - `create` expirado sem remoção;
  - caminhos de leitura permissivos.
- **Baixa, DOCUMENTADA (limitação do Node):** `fs.realpathSync` na versão JS revela se um caminho negado existe.

**Mutação:** 29 mutantes nas proteções novas (M1, M3, recuperação, fila, vínculo, achados das revisões); 28 mortos (3 só depois de fortalecer os testes: TEMP/perfil com dados da conta, hash aprovado ≠ visto, isolamento degradado no start). **Sobrevive 1:** troca `close`→`exit` no lançador (corrida não reproduzida localmente em 15 repetições; `close` mantido pela semântica documentada do Node — risco residual Baixo).

**Evidência local** (Windows 11, Node 24.15, sobre `54bd40e`), separada da remota:
- runtime: 311 testes passando e 1 pulado; typecheck limpo;
- `test:sandbox` (Docker real): 18/18;
- scripts: 243 passando e 2 pulados;
- dashboard: 83 testes; typecheck e typecheck:test limpos; build;
- `check-bundle`: demo e published ok;
- lint: 0;
- contrato: tsc ok;
- adaptadores: idênticos;
- `npm audit`: 0 no runtime e 0 no dashboard;
- secret-scan: árvore e histórico ok, com 275 arquivos.

**Evidência REMOTA deste estado:** CI `51405018803` (`workflow_dispatch`) sobre `c9241b0` — verify-and-build, scope-checker-tests, codeql, secret-scan-history e build-pages-artifact com sucesso; deploy pulado (só em main). O commit seguinte só altera este registro. O CI não roda o Docker real (`test:sandbox` só local).

**Limitações e riscos pendentes**, nenhum tratado como aprovado:
1. **Rede e sinais do filho:** bloqueiam o lançamento. É preciso decidir a proposta abaixo.
2. **Docker no CI:** o `test:sandbox` roda só localmente. O workflow não foi enfraquecido nem ganhou etapa sem imagem fixada. Avaliação: um job opcional exigiria construir a imagem de teste por digest no runner, e a mudança do workflow fica para decisão.
3. **Aprovador:** é a sessão local constante `local-user`, autenticada pelo código de uso único que aparece só no terminal (Z22). Nenhuma identidade pessoal foi inventada. Identificar a pessoa depende de SR-1 (autenticação de sessão, ainda pendente).
4. **Execuções em memória:** a integração com o Event Store depende da ADR 0007, que não está aceita. Até lá, reiniciar perde o histórico das execuções, o que é seguro: nada é retomado.
5. **Resíduos:** `os.userInfo`, hostname e argv/execPath revelam a conta; `realpathSync` revela se um caminho existe.
6. **Guardas estáticas do portão:** contornáveis por reescrita (Baixa), compensadas pelo teste comportamental 423.

**Proposta: isolamento do laço** (mudança de arquitetura; NÃO implementada, depende de decisão humana)
- **Problema:** o Node 24.15 não oferece restrição de rede (não há `--allow-net`) nem de sinais e prioridade sobre processos da mesma conta. Um laço comprometido por injeção de prompt poderia exfiltrar o conteúdo lido ou derrubar o runtime.
- **Alternativas:**
  - (A) Laço num contêiner `--network none`, com os mesmos controles do sandbox (sem host, sem socket, `--cap-drop ALL`, usuário não root) e o canal pelos pipes do `docker start --attach`.
  - (B) Laço sob outra conta local ou token restrito (AppContainer, integridade baixa), mais Job Object e firewall por programa.
  - (C) Esperar uma versão do Node com permissão de rede e manter o bloqueio.
- **Consequências:**
  - (A) reaproveita a infraestrutura auditada (ADR 0006), exige uma imagem do laço por digest (Z15 e download pendentes) e Docker presente, e aumenta a latência.
  - (B) é específica do Windows, exige configuração administrativa e é difícil de testar no CI.
  - (C) não libera nada por tempo indeterminado.
- **Riscos:**
  - (A) superfície do motor Docker, um canal a mais.
  - (B) erros de ACL, privilégio para criar a conta.
- **Mitigações:** em (A), os mesmos testes negativos do sandbox, aplicados ao laço: rede, sinais (PID namespace) e disco.
- **Testes de aceitação:** a sonda `loopProbe.ts` adaptada precisa falhar em TCP, DNS e sinal ao pai, e o `fullyIsolated` só pode passar a `true` com essa evidência.
- **Recomendação:** (A), registrada como emenda da ADR 0004 ou da ADR 0006. **Pendente de decisão humana**, e não aceita aqui.

**Próximo passo:**
1. Push de `feat/block-5b`.
2. CI por `workflow_dispatch`.
3. PR em rascunho do 5B para main (sem merge).
4. Decisões humanas: proposta de isolamento, revisão humana da PR, ADRs 0005/0006/0007, criptografia, retenção, G3, Z9, Z15, I29 e SR-1.

### 0.4 Adendo 4 (2026-12-23, tarde) — vulnerabilidade Alta corrigida por contêiner; S20 continua FECHADA

**Estado inicial** (inspeção): `feat/block-5b` em `64a1a41`, igual ao remoto, árvore limpa; PR #4 (draft, `feat/block-5b` → `feat/block-5a`, empilhada) e PR #3 (draft, `feat/block-5a` → main, REVIEW_REQUIRED). Evidência REMOTA anterior: CI `51405018803` sobre `c9241b0`. Ela **não** vale para os commits abaixo.

**S20:** continua fechada. Nenhum commit deste adendo abre o portão. A produção continua montando `S20_GATE`, `launcher: null`, `sandbox: null` e nenhum comando, e a aprovação responde 423. **O lançador em contêiner NÃO é montado pela produção**: o F5 mantém `sandbox/` inalcançável a partir dos pontos de entrada, e as guardas da AST proíbem importá-lo. Testes verdes não autorizam a execução real.

**Commits** (`64a1a41..HEAD`, só locais até o push registrado abaixo):
- `946986d` corrida close/exit;
- `ec1cf7d` laço em contêiner;
- `016ebe9` fronteira de E/S;
- `eb1cbbd` relógio que volta (B1);
- `2e0bdff` cancelar a tarefa encerra as execuções dela;
- `15daed7` dashboard (F1–F9) e `revision` no contrato;
- `9a24b87` mutantes sobreviventes;
- `94f29fe` guardas da S20 pela AST;
- `85376ea` journal fechado em falha (B3) e `stateAfterRestart` (B2);
- `04e101b` endurecimento do contêiner (M1/M2 da revisão);
- `26519a7` proposta do CI com Docker.

#### Vulnerabilidade Alta — o processo do agente podia encerrar o runtime

- **Mecanismo** (medido no Node 24.15, Windows 11): `process.kill(pid)` chama `uv_kill`, que faz `OpenProcess(PROCESS_TERMINATE)` e depois `TerminateProcess`. Funciona porque o filho roda com o **mesmo token de usuário**, e a DACL padrão dos processos da conta dá esse acesso ao dono.
  - **Não é** herança de handle nem o pipe.
  - Um Job Object limita os processos do job, mas não impede abrir processos de fora dele.
  - O `--permission` do Node não cobre sinais nem rede.
  - Conclusão: não existe correção honesta dentro do Node. A garantia precisa vir de fora.
- **Reprodução controlada:** `test/fixtures/killHarness.ts` monta um "runtime" descartável. O laço (`loopKillParent.ts`) executa `process.kill(process.ppid, "SIGKILL")`.
  - Com o processo local, o runtime morre e `runtime-vivo` não aparece.
  - Em contêiner, o runtime sobrevive (status 0) e o laço conclui.
- **Correção real:** `sandbox/loopContainer.ts`, com um contêiner por execução:
  - rede e processos: `--network none`, namespaces de PID e IPC próprios;
  - privilégios: `--cap-drop ALL`, `no-new-privileges`, uid 10001;
  - sistema de arquivos: raiz só leitura, e o único mount é uma cópia somente leitura dos módulos do laço (sem repositório, socket, perfil ou segredos);
  - limites: 32 pids, 256 MiB sem swap, 1 CPU, 256 descritores, `core=0`;
  - motor: `--pull never`, `--no-healthcheck`, `--log-driver none`, hostname opaco, nenhuma variável do host;
  - dentro do contêiner, o Node roda com `--permission`, que lê só `/loop`.
- **Ciclo de vida:**
  - `docker create` devolve o id, e só então vem `start --attach`;
  - `kill` vai direcionado ao id e é repetido;
  - o fim só é informado depois de o motor confirmar que o contêiner não existe. Sem confirmação, o fim nunca é informado e o Coordinator fecha como `stop-unconfirmed`;
  - teto de vida fora do Node: o PID 1 é um `sh` supervisor que mata o laço com SIGKILL no teto (orçamento Z23 + 2 min).
- **Medido:** o `timeout` do BusyBox **não** serve, porque o vigia é um processo comum e o laço o mata. O PID 1 não recebe sinais do próprio namespace, e matar os `sleep` da contagem só antecipa o teto.
- **Comparação das alternativas** (Adendo 4 §3; análise da revisão de Docker, feita por IA):

| Alternativa | Avaliação |
| --- | --- |
| Processo local com Node `--permission` | **Insuficiente:** mesmo token do usuário; não cobre sinais nem rede. Continua bloqueado (`isolation-unavailable`). |
| Contêiner sem rede | Namespaces medidos, sem capabilities, seccomp e fim confirmado pelo motor. A base confiável inclui o motor, o kernel WSL2 compartilhado e o 9p de `C:\`. |
| Conta Windows restrita | Fronteira nativa do SO, mas exige criar uma conta, configurar o firewall por conta (WFP) e um Job Object/serviço. É mudança global sensível, difícil de testar no CI. |
| **Híbrida: contêiner + `--permission` dentro (ESCOLHIDA)** | Defesa em profundidade: o `--permission` cobre o que o contêiner deixa ver (o mountinfo mostra o caminho do host). Os dois limites são testados separadamente. |

- **Registro arquitetural:** isto é uma **proposta de emenda** à ADR 0004 (R9) e à ADR 0006: o laço roda no motor de contêiner, e não como processo local. Está implementada e testada em ambiente controlado, mas **não foi aceita**: depende de decisão humana, assim como a imagem do laço (Z15). Não substitui a revisão humana.

#### Isolamento demonstrado (Docker Desktop 29.9.2 / WSL2; `loopContainer.docker.ts` 8/8)

- **Rede:** usa um controle POSITIVO, em que um contêiner com rede alcança o servidor de teste do host. Já o laço falha em TCP para os mesmos alvos e em DNS, e só vê a interface `lo`.
- **Sinais:** o pid do processo de teste dá `ESRCH`; o laço só enxerga pids do próprio namespace.
- **Disco e descendentes:** `/etc`, `/proc/self/mountinfo`, `/proc/1`, `/tmp` e `/loop`, além de spawn e worker, dão `ERR_ACCESS_DENIED`.
- **Identidade:** nenhum marcador do host (conta, home, hostname) aparece em argv, cwd, env ou hostname; o uid é 10001.
- **Cancelamento:** o contêiner é removido antes de o fim ser informado. Kill repetido é idempotente. Kill imediato, durante a criação, repetido 3×, não deixa sobra, também conferido 5 s depois.
- **Teto de vida:** encerra um laço parado e um adversário que tenta matar todo pid visível.
- **Ponta a ponta:** o Coordinator, com o portão aberto **só no teste**, completa uma execução com esse lançador.
- **Não garantido:**
  - o kernel da VM é compartilhado, e um exploit de kernel ou runc chega à VM e ao 9p de `C:\`;
  - não há AppArmor nem userns-remap: o uid 10001 é o mesmo na VM;
  - o digest garante o conteúdo da imagem, não a segurança dela;
  - não foi reproduzido em Linux nativo; o CI com Docker é proposto, não aplicado.

#### Corrida close/exit (§4)

Resolvida **por construção**: `wireLoopChild` termina o canal SOMENTE no `close`, exatamente uma vez. O `exit` arma um prazo de esvaziamento (`EXIT_DRAIN_MS`); se o `close` não vier, o fim é forçado. `error` só encerra quando não há pid (falha de spawn); um erro de kill com o processo vivo deixou de parecer fim (bug novo, corrigido).

Os testes são determinísticos, com filho falso e relógio simulado, em `loopChannel.test.ts`. Cobrem:
- exit antes de close e close antes de exit;
- close ausente e exit ausente;
- erro com o processo vivo;
- linha parcial e o limite exato (L3);
- pedaços multibyte divididos no meio da linha;
- kill e send depois do fim;
- fim duplo.

O mutante `close`→`exit`, que sobrevivia no Adendo 3, agora morre.

#### Revisões independentes (subagentes; são IA, NÃO revisão humana nem aprovação)

| Revisão | Achados | Destino |
| --- | --- | --- |
| Processos (adversarial, Docker) | M1 Média: contêiner criado depois do fim informado (reproduzido 3/3); M2 Média: contêiner sobrevivia à morte do runtime; B1/B2/B3 Baixas | M1, M2 e B1 **corrigidos** com teste em Docker real; B2 (TOCTOU do preparo, entrada do operador) e B3 (isolamento declarado estático) **documentados** como residuais |
| Docker e endurecimento | Média: sem `--pull never`; Baixas: mountinfo revela o caminho do host (comentário falso), `core=0`, preparo em `%TEMP%`, sem userns-remap/AppArmor | Flags aplicadas, comentário corrigido e teste de mountinfo. userns-remap/ECI e seccomp próprio exigem **decisão humana** (configuração global) |
| Testes e mutação | 29 mutantes, 13 sobreviventes; D3 (falha de conexão vira remoção confirmada) é lacuna de segurança | D3, D4, D5, D7, D8, C5, C6, C8 e L3 agora **morrem** com testes novos; equivalentes: C9, L1, L4, L5 (D2 quase equivalente) |
| Adversarial geral (S20) | A1 Média: guardas por regex contornáveis (`!false`, apelido, espalhamento; reproduzido); A2/A3/A4/A5 Baixas; nenhuma Crítica nem Alta; aprovação não reutilizável | A1–A3 **corrigidos** (guardas pela AST; os 3 ataques falham), A4 testado, A5 parcial (vírgula/aspas recusadas) |
| Persistência | B1 Média (relógio que volta derrubava a inicialização); B2 (contrato contradiz a tabela); B3 (journal aberto em falha); B4 (ops em memória) | B1, B2 e B3 **corrigidos** com teste e mutação; B4 documentado |
| Backend (E2E por HTTP) | Bug 1: cancelar a tarefa não encerrava a execução aguardando aprovação; Bug 2: 409 em vez de 404 para tarefa inexistente | Bug 1 **corrigido** (unidade + HTTP + mutação); Bug 2 **pendente** (muda o contrato da API) |
| Frontend | F1–F10 (texto do 423 falso, regressão de estado no empate, cancelamento sem releitura, a11y) | F1–F9 **corrigidos** com testes; `revision` monotônica no contrato; F4 (releitura após reconexão do SSE) **corrigido** em `254683c` (mutação: as duas pontas mortas). F10 (jargão) está pendente |
| CI/CD | Proposta e patch do job opcional com Docker | `docs/propostas/ci-sandbox-docker.md` e `.patch` (**não aplicado**: G4) |
| Governança | Recomendações para ADR 0005/0006/0007, G3, Z9, Z15, I29, Z22/SR-1 | Somente recomendações; **nada aceito** (seção 7) |
| Documentação | Incoerências entre o plano, a matriz e as ADRs | Matriz atualizada (RQ-69, RQ-71, RQ-72, RQ-45); runbook novo (`docs/operacao-runbook.md`); o restante está listado como pendência abaixo |

**Mutação deste adendo:**
- **Mortos:**
  - fora do Docker: exit em vez de close; error sempre encerra; sem fim forçado; tarefa cancelada ignorada; relógio sem limite; D3, D4, D5, D7, D8; C5, C6, C8; L3; B3; os três ataques A1/A2;
  - em Docker real: sem `--network none` (6 falhas) e supervisor sem SIGKILL.
- **Equivalentes:**
  - "kill durante o create ignorado": a checagem depois do start para e confirma o mesmo contêiner;
  - uma das duas guardas `exited` do canal;
  - C9, L1, L4 e L5.

**Evidência local** (Windows 11, Node 24.15, Docker Desktop 29.9.2, sobre `26519a7`; separada da remota):
- runtime: 339 testes, 338 passando, 1 pulado e 0 falhas; typecheck com 0 erros;
- `test:sandbox` (Docker real, `sandbox.docker.ts` + `loopContainer.docker.ts`): **26/26**; 0 contêineres `agentes.sandbox=1` sobrando; 0 diretórios de preparo sobrando;
- scripts: 245 testes, 243 passando e 2 pulados (links simbólicos no Windows);
- dashboard: 85/85; typecheck e typecheck:test com 0 erros; lint (`--max-warnings 0`) rc 0; build rc 0;
- `check-bundle` demo e published: ok, 5 arquivos cada;
- contrato: tsc com 0 erros; adaptadores: os 10 idênticos;
- `npm audit`: 0 no runtime e 0 no dashboard;
- secret-scan: árvore e histórico ok, 286 arquivos.

**Evidência REMOTA:**
- `feat/block-5b` foi enviada sem force (`64a1a41..91d877f`, avanço rápido).
- CI `51422248828` (`workflow_dispatch`) sobre `91d877f`: verify-and-build, scope-checker-tests, codeql, secret-scan-history e build-pages-artifact com sucesso; deploy pulado (só em main). Vale para `91d877f`.
- CI `51422855764` (`workflow_dispatch`) sobre `a7a78f3`, que inclui `254683c` (F4): os mesmos cinco jobs com sucesso e deploy pulado. O commit que registra esta linha só altera documentação.
- O CI não roda o Docker real; o job que faria isso está só proposto.
- CI verde não é aprovação de segurança, e o CI da PR #4 não aprova a PR #3.

#### Riscos pendentes (nenhum tratado como aprovado)

1. **A emenda de isolamento não foi aceita.** O lançador em contêiner existe só em testes. Antes de abrir a S20, o isolamento declarado precisa vir de uma sondagem do ambiente (B3 da revisão de processos), não de uma constante.
2. **Base confiável do Docker Desktop:**
   - o kernel é compartilhado e o 9p dá acesso a todo `C:\`;
   - não há AppArmor nem userns-remap;
   - mitigações adicionais (seccomp próprio, ECI) dependem de decisão humana.
3. **Linux nativo não testado:** o job de CI está proposto, não aplicado.
4. **TOCTOU do preparo:** junção em diretório intermediário. A entrada vem do operador, não do modelo.
5. **Bug 2 do backend:** 409 em vez de 404.
6. **Frontend:** F10 (jargão e formatos de data).
7. **Persistência:** B4 (`journal.ops` em memória). Execuções continuam em memória, porque a ADR 0007 não foi aceita.
8. **Aprovador:** a sessão local `local-user` (SR-1 pendente).
9. **Revisão humana das PRs #3 e #4:** pendente. CI verde da #4 não é aprovação da #3.

**Próximo passo exato:**
- **Para a pessoa responsável:** decidir sobre
  - a emenda de isolamento (contêiner híbrido) e a imagem do laço (Z15);
  - a aplicação do patch de CI (G4);
  - as ADRs 0005, 0006 e 0007, a criptografia, a retenção, G3, Z9, I29 e SR-1;
  - a revisão humana das PRs #3 e #4.
- **Técnico, independente de decisão:** Bug 2 (com mudança de contrato a confirmar), F10 e B4.

### 0.5 Comando complementar de 2026-12-23 (noite): pendências independentes do Adendo 4; S20 continua FECHADA

O comando complementar do usuário pediu para avançar nas pendências independentes **sem interromper nem substituir** o comando mestre. Execução feita por IA (Claude), sem revisão humana.

**Isolamento do trabalho:**
- worktree separada, fora da pasta do repositório: branch **`feat/block-5b-pendencias`**, criada a partir de `f0c45b8`;
- `feat/block-5b` **não foi tocada**;
- na verificação inicial não havia outra worktree, outra branch em edição nem tarefa em segundo plano associada à `feat/block-5b`, e todo o trabalho desta etapa ficou na branch separada;
- `node_modules` por junção, só leitura, com os mesmos pacotes do checkout principal;
- **nada enviado ao remoto**: o comando não autorizou push.

**Estado inicial conferido:**
- `feat/block-5b` = `origin/feat/block-5b` = `f0c45b8`, árvore limpa;
- PR #4 e PR #3 abertas como rascunho, sem merge;
- últimos CI em `feat/block-5b`: 51422855764 sobre `a7a78f3` e 51422248828 sobre `91d877f`, ambos sucesso (o `f0c45b8` é só documentação e não teve CI próprio).

**F10, dashboard. IMPLEMENTADO e TESTADO** (`d314343`):
- linguagem mais simples no painel de execução:
  - sem "Bloco 5B" nem "Z15" na tela;
  - "Commit-base" passa a "Versão do código (commit)";
  - "workspace" passa a "cópia isolada do código";
  - "Concessões restritas" passa a "Permissões especiais";
  - o termo técnico continua entre parênteses onde serve para conferir (commit, hash, sandbox);
- preservados: "Portão da S20 FECHADO", alerta de parada NÃO confirmada, código "SOMENTE no terminal" e "Nada foi aplicado ao repositório";
- datas do prazo de aprovação e do histórico com dia, mês, ano, hora e fuso (`executionDates.ts`; antes o histórico só tinha a hora e o prazo dependia do formato padrão do navegador);
- data inválida não vira "Invalid Date".

**Contrato HTTP, 404. PROPOSTA com patch testado, NÃO APLICADA** ([`propostas/contrato-404-tarefa.md`](propostas/contrato-404-tarefa.md) e `.patch`):
- causa: o `taskInfo` de `app.ts` engole qualquer erro (inclusive o 404 do chat) e o Coordinator trata `null` como "não planejada", o que dá 409;
- recomendação: código novo `task-not-found` (404), com falhas de armazenamento continuando fail-closed (409);
- o patch foi validado num branch temporário, depois removido: runtime 339 (338 passaram, 1 pulado), dashboard 87/87, typecheck, lint, e 2/2 mutações mortas;
- **depende da decisão de contrato.**

**B4, journal. PROPOSTA, NÃO IMPLEMENTADA** ([`propostas/journal-ops-memoria.md`](propostas/journal-ops-memoria.md)):
- `journal.ops` guarda o histórico inteiro, inclusive versões superadas, durante todo o processo. Ele é usado só uma vez, no `reduce` da inicialização;
- risco de perda: baixo **com** `AGENTES_RUNTIME_DATA_DIR` configurado (`synchronous = FULL`, transação por unidade). **Sem** ele (padrão), não há journal e um reinício perde tudo, por desenho;
- riscos de memória e de tempo de inicialização: médios no uso longo;
- lacuna de auditoria: as execuções vivem só em memória;
- recomendação, em ordem:
  - A: liberar a cópia após a inicialização (pequena, sem mudar formato);
  - C: compactação offline, que depende da decisão de retenção;
  - D: execuções no journal, que depende da ADR 0007;
- nada foi implementado: o Bloco 7 segue a ADR 0007, que é proposta.

**Reavaliação dos riscos do Adendo 4** (ambiente local: Windows 11 com Docker Desktop/WSL2; a suíte de Docker real foi repetida nesta etapa):

| Risco | Classificação | Evidência e observação |
|---|---|---|
| Processo do agente encerra o runtime (Alta) | **Corrigido no lançador em contêiner; não integrado à produção** | O `test:sandbox` passou 26/26 nesta etapa: a reprodução com processo local mata o runtime, e com contêiner o runtime sobrevive. Na produção, `launcher: null` com a S20 fechada, então nenhum laço roda. |
| Isolamento de rede e de sinais | **Mitigado e testado só em Docker Desktop/WSL2** | Isolamento (§5): sem rede, com controle positivo; sem sinais ao host; sem descendentes. M2 (adversário que mata todo PID visível) foi contido pelo supervisor PID 1. Não demonstrado em Linux nativo. |
| Docker Desktop e kernel compartilhado | **Mitigado; residual dependente de decisão humana** | Sondagem desta etapa: `seccomp=builtin`, `cgroupns`, cgroup v2, **sem userns-remap e sem AppArmor**. O contêiner do laço tem CapEff=0, NoNewPrivs=1 e Seccomp=2 (filtro). Uma fuga do kernel atingiria a VM do Docker Desktop, que é compartilhada com outros contêineres. Perfil seccomp próprio, userns-remap ou VM dedicada: decisão pendente. |
| Compartilhamento de disco e acesso ao `C:\` | **Mitigado; residual dependente de decisão humana** | Um contêiner sem montagens não vê `/mnt` nem `/mnt/host` (sondado nesta etapa). O laço só monta o diretório de preparo, somente leitura. A VM do Docker Desktop tem acesso às unidades do host, então uma fuga do contêiner para a VM (risco anterior) alcançaria os arquivos do usuário. O `mountinfo` revela o caminho do preparo (registrado no §0.4). |
| Ausência de testes em Linux nativo | **Não testado** | O job opcional de CI ([`propostas/ci-sandbox-docker.md`](propostas/ci-sandbox-docker.md)) continua **não aplicado** (G4, decisão humana). |
| Isolamento declarado por constante (`CONTAINER_LAUNCHER_ISOLATION`) | **Pendente** (não explorável hoje: nenhum lançador na produção) | A constante declara tudo `true` sem conferir o ambiente. Antes da S20 é necessária uma sondagem real a cada inicialização (motor disponível, imagem pelo digest, `--network none` efetivo, seccomp ativo, sem socket), com fail-closed em `isolation-unavailable`. |
| TOCTOU no diretório de preparo | **Mitigado; residual pendente** | `stage()` confere com `lstat` só o último componente e copia depois (janela entre conferir e copiar; componentes intermediários não conferidos). Explorar exige escrever nos fontes do runtime ou no diretório temporário do mesmo usuário, e esse atacante já controla o runtime. O laço não tem caminho de escrita no host (montagem somente leitura). Correção sugerida: abrir sem seguir links e copiar do descritor, com caminho real conferido. |
| Identidade do aprovador `local-user` | **Dependente de decisão humana** (SR-1/SR-8) | A aprovação vale pela sessão local (token de escrita mais código de uso único no terminal), não por uma identidade pessoal. Nenhuma identidade foi inventada. Identidade forte é decisão pendente. |
| Journal em memória e execuções não persistidas | **Pendente** (B4; ADR 0007) | Ver a proposta acima. |
| Corrida close/exit | **Corrigido** (§0.4, `946986d`) | Coberto pelos testes deterministas de `loopChannel.test.ts`, que passaram na suíte do runtime desta etapa. |

**Evidências locais desta etapa** (worktree em `d314343`):
- dashboard:
  - `npm test` 87/87;
  - `typecheck`, `typecheck:test` e `lint` rc 0;
  - `build` rc 0;
  - build publicado, com a mesma variável do CI, rc 0;
  - `check-bundle` demo e published ok (5 arquivos cada);
- mutação do formatador de datas (sem fuso): 2 falhas, ou seja, morta;
- runtime `npm test`: 339 (338 passaram, 1 pulado). Typecheck rc 0;
- `test:sandbox` (Docker real) 26/26, sem contêineres sobrando;
- scripts: 245 (243 passaram, 2 pulados);
- secret-scan da árvore ok (288 arquivos);
- **CI remoto não executado** para estes commits: nada foi enviado.

**Revisão independente, feita por IA (subagente, não humana):**
- nenhum achado High ou Medium;
- 3 Low e 3 Nit, todos tratados:
  - texto do isolamento do trabalho corrigido;
  - ressalva do modo sem `AGENTES_RUNTIME_DATA_DIR` no B4;
  - ramo `"unavailable"` do patch confirmado fail-closed nas 4 chamadas (continua sem teste próprio, como declarado);
  - teste do patch com o status real 404 (patch regenerado e retestado: runtime 339 (338 passaram, 1 pulado), dashboard 87/87);
  - "Comandos fixos: nenhum" sem afirmação datada;
  - teste do fuso tolerante a ICU (`87cfbb8`).

**Governança preservada:**
- a S20 continua fechada e o `app.ts` de produção não foi alterado nesta branch;
- nenhuma ADR foi aceita;
- emenda de isolamento, Z15 e o job de Docker no CI não foram aplicados;
- `.github/**` não foi tocado;
- sem merge, deploy ou push.

**Decisões do usuário preparadas:**
- aplicar ou não o patch do 404;
- autorizar a alternativa A do B4;
- enviar `feat/block-5b-pendencias` (ou incorporá-la por avanço rápido em `feat/block-5b`);
- as já listadas no §0.4 (emenda de isolamento, Z15, CI Docker/G4, S20 + SR-8, ADRs 0005–0007, criptografia, retenção, G3, Z9, I29, SR-1, userns-remap/seccomp, revisão humana das PRs #3 e #4, liberação de produção).

### 0.6 Retomada do comando mestre (2026-12-23, noite) — Adendo 5 incorporado; B4-A, TOCTOU e isolamento medido; S20 continua FECHADA

O usuário pediu para retomar o comando mestre, incorporar o Adendo 5 (§0.5) e continuar as frentes independentes. Execução feita por IA (Claude), sem revisão humana.

**Incorporação do Adendo 5:**
- `feat/block-5b` era ancestral direta de `feat/block-5b-pendencias` (zero divergência, zero conflito);
- avanço rápido **local** de `feat/block-5b` para `3c6e6e6`, sem merge, rebase nem cherry-pick;
- F10 preservado; as propostas do 404 e do B4 entraram no planejamento;
- a worktree `feat/block-5b-pendencias` foi mantida, sem trabalho novo;
- **nada enviado ao remoto**: o push da branch nova depende de autorização, e `feat/block-5b` fica à frente de `origin` sem push.

**Avaliações:**
- **Contrato 404:** a recomendação (alternativa A) é mantida. **Continua NÃO aplicada**, porque é uma decisão de contrato reservada ao usuário. Única lacuna conhecida: falta teste para o ramo `"unavailable"`.
- **B4, alternativa A: IMPLEMENTADA e TESTADA** (`5eb6088`):
  - `journal.ops` deu lugar a `takeOps()`, que entrega uma vez e libera; a segunda chamada dá `ops-already-taken`;
  - formato, cadeia, gravação e semântica não mudaram, então não há mudança de arquitetura;
  - as alternativas C (compactação) e D (execuções no journal) continuam dependentes de decisão (retenção e ADR 0007);
  - mutação: 2 falhas, morta.

**TOCTOU no preparo: CORRIGIDO, com residual documentado** (`stageLoopModules`, em `sandbox/loopContainer.ts`):
- origem conferida em sequência: `lstat`, abertura, `fstat` com o mesmo dev/ino, um único vínculo e ino diferente de zero;
- caminho real exatamente igual a `<raiz real>/<módulo>`; no Linux, o caminho do descritor também é conferido via `/proc/self/fd`;
- conteúdo lido do descritor; destino criado com `wx` em diretório conferido;
- testes:
  - junção intermediária recusada;
  - hardlink recusado;
  - não-arquivo, nome inválido e destino repetido recusados;
  - preparo parcial removido;
- mutações (sem `realpath`, sem `wx`, sem `nlink`): 3 de 3 mortas;
- **residual:** no Windows, uma troca dupla de componente intermediário entre abrir e resolver o caminho ainda passa, porque o Node não tem `openat`. O ataque exige escrita nos fontes do runtime pelo mesmo usuário.

**Isolamento declarado por constante: CORRIGIDO no lançador; o lançador continua fora da produção:**
- **antes:** a fábrica do lançador em contêiner declarava a constante;
- **agora:** ela declara o resultado de `probeLoopIsolation`. A sondagem roda num contêiner efêmero com o **mesmo** endurecimento (`LOOP_HARDENING_ARGS`, compartilhado com o `create` do laço) e o resultado passa por "e" com o teto `CONTAINER_LAUNCHER_ISOLATION`;
- o que a sondagem mede:
  - interfaces ativas além de `lo`;
  - CapEff, NoNewPrivs e modo seccomp;
  - socket do Docker;
  - uid;
  - PID próprio igual a 1;
  - opção `ro` da montagem `/`;
- parser estrito: falha fechada com chave ausente, repetida, desconhecida ou valor vazio;
- o Coordinator já recusa lançador que não esteja completamente isolado (`isolation-unavailable`);
- a governança por AST passou a proibir também `probeLoopIsolation` em produção;
- **controles reais desta etapa** (Docker Desktop/WSL2):

  | Configuração | Resultado da sondagem |
  |---|---|
  | endurecido | tudo isolado |
  | `--network bridge` | `network=false` |
  | `--pid host` | `signals=false`, `childProcesses=false` |
  | sem `--read-only` | `filesystem=false` |

**Revisão independente, feita por IA (subagente, não humana), das mudanças de staging e sondagem:**

| Achado | Severidade | Situação |
|---|---|---|
| A sondagem media a permissão do usuário, não a montagem: `touch /` falha para o uid 10001 mesmo sem `--read-only` (falso positivo) | Alta | **Corrigido:** passa a ler a opção da montagem em `/proc/self/mounts`. O controle "sem `--read-only`" agora reprova |
| O teste trocava também o `none` do `--ipc` | Alta | **Corrigido.** A execução anterior da suíte Docker falhou exatamente por isso (`invalid IPC mode: bridge`), e a falha fica registrada |
| Interfaces de reserva do kernel contadas | Média | **Corrigido:** só contam interfaces ativas (IFF_UP) |
| `/proc/net/dev` ilegível dava 0 (falha aberta) | Média | **Corrigido:** ilegível gera valor vazio, que significa não isolado |
| TOCTOU residual maior do que o comentário dizia | Baixa | **Corrigido:** comentário honesto e conferência do descritor no Linux |
| Hardlink não detectado | Baixa | **Corrigido**, com teste |
| `ino` igual a 0 anulava a comparação | Baixa | **Corrigido** |
| Contêiner da sondagem podia sobrar no tempo-limite | Baixa | Documentado: `--rm`, script curto e falha fechada |
| A sondagem não monta `/loop` e roda uma vez por fábrica | Nit | Documentado |

**Riscos do Docker Desktop:** a classificação do §0.5 se mantém. Mitigado, com residual dependente de decisão humana: sem userns-remap e sem AppArmor, e com a VM compartilhada que enxerga as unidades do host. A sondagem nova também passa a recusar o lançador onde o endurecimento não for efetivo.

**Evidências locais desta etapa** (`e0afa92`):
- runtime `npm test`: 347 testes (346 passaram, 1 pulado, 0 falhas); typecheck rc 0;
- `test:sandbox` (Docker real): 27/27, sem contêineres sobrando. A execução anterior teve 26/27, com a falha do teste corrigida (achado 2), e fica registrada;
- scripts: 245 (243 passaram, 2 pulados);
- secret-scan da árvore ok (291 arquivos);
- patches de proposta: a cópia de trabalho deles era convertida para CRLF pelo `core.autocrlf` e deixava de aplicar. A versão versionada estava íntegra. Correção: `.gitattributes` com `docs/propostas/*.patch text eol=lf`. Depois disso, `git apply --check` rc 0 no 404 e `--cached` rc 0 no CI Docker;
- dashboard não alterado nesta etapa: a última evidência é a do §0.5 (87/87);
- **CI remoto não executado**: nada foi enviado.

**Publicação autorizada pelo usuário (2026-12-23):**
- verificação antes do push:
  - branch `feat/block-5b`, árvore limpa;
  - exatamente 9 commits à frente e 0 atrás de `origin` (ainda em `f0c45b8`);
  - nada em `.github/**`; patches de proposta conferidos;
- `git push origin feat/block-5b`: avanço rápido `f0c45b8..1d66138`, sem force; a PR #4 (rascunho) passou a apontar para `1d66138`;
- **CI 51452126310** (`workflow_dispatch` sobre `1d66138`): **sucesso** — `verify-and-build`, `scope-checker-tests`, `codeql`, `secret-scan-history` e `build-pages-artifact` com sucesso; `deploy` pulado (só na `main`);
- registro documental `8b67528`, enviado em seguida por avanço rápido: **CI 51453995349** sobre `8b67528` com **sucesso** — `verify-and-build`, `scope-checker-tests`, `codeql`, `secret-scan-history` e `build-pages-artifact` com sucesso; `deploy` pulado. Separação: a validação do **código** é a do CI 51452126310 (`1d66138`); o CI 51453995349 valida o commit **documental** `8b67528`, que não muda código;
- CI verde **não** é aprovação de segurança nem revisão humana. A PR #3 não foi alterada. Sem merge e sem deploy. S20 fechada.

**Decisões do usuário (sem mudança de escopo):**
- ~~push de `feat/block-5b`~~ (feito, ver acima), agora à frente de `origin` com 9 commits (`d314343`…`12c190d` e este registro), e/ou da `feat/block-5b-pendencias`;
- contrato 404;
- B4 C/D (retenção, ADR 0007);
- emenda de isolamento e integração do lançador (agora com isolamento medido) à produção;
- Z15;
- CI Docker (G4);
- S20 + SR-8;
- ADRs 0005–0007;
- criptografia, identidade do aprovador, G3, Z9, I29, SR-1;
- userns-remap/seccomp;
- revisão humana das PRs #3 e #4;
- produção.

### 0.7 Decisões pendentes do usuário — consolidação de 2026-12-23 (substitui a lista do §7 onde houver divergência; o §7 fica como histórico)

Consolidado por IA a partir dos §0.4–§0.6, das ADRs, da matriz e do runbook. **Nada aqui foi decidido nem aplicado.** Ordem: segurança, isolamento, governança e integração das PRs.

**Auditoria de continuidade:**
- os §0.4–§0.6 representam o estado atual;
- os §0.4 e §0.5 contêm classificações depois atualizadas pelo §0.6: isolamento declarado por constante (corrigido no lançador) e TOCTOU (corrigido, com residual). Prevalece o §0.6;
- ADR 0004 aceita (rev. 2, S20 atrás de portão); ADRs 0005, 0006 e 0007 propostas;
- runbook coerente com o código: 423 da S20, 503 de parada não confirmada e `isolation-unavailable` com sondagem.

#### D1. Revisão humana das PRs #3 e #4 e ordem de integração

| | |
|---|---|
| **Pendente** | A PR #3 (`feat/block-5a` → `main`, rascunho) e a PR #4 (`feat/block-5b` → `feat/block-5a`, empilhada) não têm revisor humano. A `main` exige 1 aprovação, com `enforce_admins` (G6). |
| **Por quê** | Nenhuma revisão de IA substitui a humana (Z13/AGENTS.md). Sem merge, nada chega à `main` nem à produção. |
| **Alternativas** | (a) revisar e integrar a #3, depois rebasear a #4 sobre a `main`; (b) revisar as duas juntas e integrar em sequência; (c) manter como rascunho até as decisões D2–D4. |
| **Riscos** | A #4 é grande e depende da #3. Integrar a #3 sozinha leva a governança, o sandbox desativado e as correções. Com a S20 fechada, nenhuma das duas habilita execução real. |
| **Recomendação** | (a): revisar a #3 primeiro, por ser a base e de menor risco funcional. A #4 vem em seguida, com foco no Coordinator, na aprovação vinculada e na governança por AST. |
| **Dependências** | Exige convidar um revisor humano (autorização do dono). D2–D4 não bloqueiam a revisão. |
| **Consequência** | É o caminho crítico de toda integração. |

#### D2. Emenda de isolamento: laço em contêiner (ADR 0004 R9 / ADR 0006)

| | |
|---|---|
| **Pendente** | Aceitar ou não que o laço do agente rode num contêiner sem rede (`loopContainer.ts`) em vez de num processo local. |
| **Por quê** | Única correção demonstrada da vulnerabilidade Alta (o laço local consegue encerrar o runtime). O processo local continua bloqueado. |
| **Alternativas** | (a) aceitar o contêiner híbrido; (b) VM dedicada (mais isolamento, mais custo operacional); (c) não liberar execução real. |
| **Riscos** | Docker Desktop com kernel compartilhado, sem userns-remap e sem AppArmor; a VM enxerga as unidades do host; nada testado em Linux nativo. |
| **Recomendação** | (a), condicionada a D4 (CI Docker em Linux) e a D5 (endurecimento do host) antes da S20. A sondagem real já recusa o lançador onde o endurecimento falhar. |
| **Dependências** | D3 (imagem), D4, D5. Pré-requisito de D6. |
| **Consequência** | Sem D2, o 5B termina com a S20 fechada para sempre. |

#### D3. Imagem do laço e comandos permitidos (Z15)

| | |
|---|---|
| **Pendente** | Construir ou escolher uma imagem própria mínima, fixada por digest, e definir a lista de comandos (hoje vazia; `run_command` não executa nada). |
| **Por quê** | O vínculo usa um marcador de imagem nula, e o runtime recusa rodadas sem digest real. |
| **Alternativas** | (a) imagem mínima própria (Node e ferramentas estritas), com build reprodutível; (b) imagem oficial fixada por digest (a dos testes); (c) manter sem comandos (o agente só lê e escreve na cópia isolada). |
| **Riscos** | Imagem grande amplia a superfície de ataque; build sem reprodutibilidade quebra o vínculo; comandos abrem execução arbitrária se a lista não for exata. |
| **Recomendação** | (c) na primeira liberação; (a) depois, com argv exatos por papel. |
| **Dependências** | D2. |
| **Consequência** | Define o que um agente consegue validar (testes e lint) dentro da execução. |

#### D4. Job opcional de Docker real no CI (G4, `.github/**`)

| | |
|---|---|
| **Pendente** | Aplicar `docs/propostas/ci-sandbox-docker.patch`: job fora do `needs` do deploy, imagem por digest, `contents: read`. |
| **Por quê** | O isolamento só foi demonstrado no Docker Desktop/WSL2. Uma regressão nos argumentos do contêiner passa no CI atual. |
| **Alternativas** | (a) job opcional (recomendado); (b) passo dentro do `verify-and-build` (rejeitado: enfraquece o check obrigatório); (c) não aplicar. |
| **Riscos** | Depende de pull anônimo do Docker Hub; acrescenta de 3 a 6 minutos. |
| **Recomendação** | (a). |
| **Dependências** | Nenhuma técnica. Precede a S20. |
| **Consequência** | Primeira evidência em Linux nativo (cgroup v2 e kernel do host). |

#### D5. Endurecimento do motor (userns-remap ou ECI, perfil seccomp próprio)

| | |
|---|---|
| **Pendente** | Configuração global do Docker no computador: uid remapeado, seccomp mais restrito que o padrão, ou ECI. |
| **Por quê** | Hoje o uid 10001 do contêiner é o mesmo na VM, e o seccomp é o padrão do motor. |
| **Alternativas** | (a) userns-remap ou ECI; (b) perfil seccomp próprio; (c) aceitar o residual com a S20 limitada a tarefas de leitura. |
| **Riscos** | Configuração global afeta outros projetos; um perfil seccomp errado quebra o Node. |
| **Recomendação** | (b) primeiro, versionado e testado no `test:sandbox`; (a) quando houver máquina dedicada. |
| **Dependências** | D2. |
| **Consequência** | Reduz o impacto de uma fuga do contêiner. |

#### D6. Abertura da S20 (execução real) e SR-8

| | |
|---|---|
| **Pendente** | Abrir o portão `S20_GATE`, ligar lançador e sandbox na produção e passar pela revisão de segurança humana (SR-8). |
| **Por quê** | É o objetivo funcional do 5B. |
| **Alternativas** | (a) etapa 1 restrita (agentes só de leitura, sem comandos, um por vez, orçamento curto); (b) não abrir. |
| **Riscos** | Execução de código gerado por modelo; dependência de D2–D5 e D7. |
| **Recomendação** | (a), só depois de D1, D2, D4, D7 e da revisão humana SR-8. |
| **Dependências** | D1, D2, D3, D4, D7 (D5 recomendada). |
| **Consequência** | Habilita o produto de ponta a ponta. Sem isso, o painel só prepara e recusa (423). |

#### D7. Identidade do aprovador (SR-1, Z22)

| | |
|---|---|
| **Pendente** | Hoje o aprovador é a sessão local `local-user`: token de escrita mais código de uso único exibido no terminal. |
| **Por quê** | Auditoria e responsabilidade: quem aprovou. |
| **Alternativas** | (a) manter a sessão local para uso individual e registrar isso na ADR; (b) autenticação de sessão com usuário nomeado; (c) assinatura por chave do aprovador. |
| **Riscos** | (b) e (c) mudam a arquitetura e a superfície de autenticação. |
| **Recomendação** | (a) para uso pessoal local, documentada como limite; (b) antes de qualquer uso multiusuário. |
| **Dependências** | Precede D6 para uso além do individual. |
| **Consequência** | Define a validade da trilha de aprovação. |

#### D8. Persistência: ADR 0007, retenção, criptografia e execuções no journal

| | |
|---|---|
| **Pendente** | Aceitar a ADR 0007 (proposta); retenção (alternativas A–C); criptografia em repouso (A–D); gravar execuções no journal (B4-D). |
| **Por quê** | Com persistência, a capacidade não volta (503 permanente) e o texto fica em claro no disco. Execuções não são auditáveis depois de um reinício. |
| **Alternativas** | Retenção: compactação offline (recomendada), DELETE pela interface ou expiração automática (rejeitada). Criptografia: volume do SO (B), por campo (C) ou SQLCipher (D). |
| **Riscos** | C ou D apressadas causam perda irrecuperável do histórico; expiração automática apaga sem confirmação. |
| **Recomendação** | Aceitar a ADR 0007; retenção A; criptografia B agora e C depois; B4-D antes da S20. |
| **Dependências** | B4-D precede D6. |
| **Consequência** | A persistência continua opcional e desligada por padrão. |

#### D9. Contrato HTTP 404 (`task-not-found`)

| | |
|---|---|
| **Pendente** | Aplicar `docs/propostas/contrato-404-tarefa.patch`. |
| **Por quê** | Tarefa inexistente hoje responde 409 `task-not-planned`, de forma incoerente com o chat. |
| **Alternativas** | Código novo `task-not-found` (recomendado), reusar `not-found`, ou manter. |
| **Riscos** | Baixos; falta teste para o ramo `"unavailable"`. |
| **Recomendação** | Aplicar, acrescentando esse teste. |
| **Dependências** | Nenhuma. |
| **Consequência** | Pequena melhoria de contrato; não bloqueia nada. |

#### D10. Governança: ADR 0005, G3, G5, Z5, L6, Z9, I29

| Item | Pendente e por quê | Recomendação | Dependências |
|---|---|---|---|
| ADR 0005 | Governança unificada. Está proposta e já é aplicada em código (motor, AST e checker). | Aceitar depois da revisão humana da PR #3 | D1 |
| G3 | O texto (agents.json, adaptadores, política) ainda descreve escrita do developer/coordinator em `apps/runtime/src`, que o motor já recusa | Alternativa A (alinhar o texto ao motor), com ciência humana | ADR 0005 |
| G5 | Leitura dos nove agentes | (b) como política agora; (c) como alvo | ADR 0005 |
| Z5 | Escrita do qa em `apps/*/test/**` | Manter negada até haver CI remoto, 2º revisor e sandbox para testes | D4, D6 |
| L6 | Testes graváveis executam código no CI | Não aceitar antes do P1 remoto | — |
| Z9 | Provedores de modelo e teto de tokens | Nenhum provedor até o aceite; primeiro modelo local, provedor externo só com redação | D6 |
| I29 | Aplicação do patch produzido pelo agente ao repositório (hoje manual e inexistente) | Revisão e aplicação manuais, sem escrita do runtime no repositório | D6 |
| ADR 0006 | Sandbox Docker (proposta) | Aceitar junto com D2 | D2 |

#### D11. Produção

| | |
|---|---|
| **Pendente** | Liberação de produção (deploy fora do Pages de demonstração). |
| **Recomendação** | Só depois de D1, D6 e D8 e da revisão humana de segurança. Requisitos RQ-80 a RQ-83 abertos (TLS, segredos e rotação). |

**Grafo de dependências (resumo):** D1 → integração. D4 + D5 → D2 → D3 → D6. D7 + D8 (B4-D) → D6 → D10 (Z5, Z9, I29) → D11. D9 é independente.

**Próximo passo técnico sem decisão:** nenhum relevante. As frentes independentes estão esgotadas, e o que resta depende de D1–D11.

### 0.8 Preparação da revisão humana das PRs #3 e #4 (2026-12-23, noite) — S20 continua FECHADA

O relatório completo está em [`revisao-prs-3-4.md`](revisao-prs-3-4.md). É revisão de IA feita por 5 subagentes, **não humana**.

**Estado confirmado:**
- PR #3 em `c216307` e PR #4 em `8b67528`, ambas rascunho;
- as revisões existentes são só do robô do CodeQL, sem nenhuma revisão humana;
- `main` com 1 aprovação, `enforce_admins` e `strict: false`;
- `2591310` contém só o §0.7 do plano (143 linhas), coerente com os §0.4–§0.6; **pendente de autorização de push**.

**Corrigido localmente em `feat/block-5b`** (sem push):

| Commit | O que corrige | Teste e evidência |
|---|---|---|
| `06a8ea8` (governança) | **A1, Alta:** a varredura de segredos liberava qualquer chave RSA/OPENSSH (hash do cabeçalho genérico na lista geral) | Teste novo; controle positivo; mutação morta |
| `8f84e88` (governança) | TOCTOU real no `readRegular` do Publisher (alerta CodeQL) | Publisher 51/51 |
| `c56f22c` | Código de aprovação com `randomInt` (o alerta CodeQL era falso positivo) | Teste de alfabeto; mutação morta |
| `8b64738` | Achados da PR #4: sondagem exige `/loop` somente leitura; preparo 0755; `rmSync` protegido; passo do laço confere plano e agente | Mutações mortas |

**Evidências locais:**
- runtime: 350 testes (348 passaram, 2 pulados);
- `test:sandbox` (Docker real): 27/27, sem sobras;
- scripts: 244 passaram, 2 pulados;
- Publisher 51/51;
- lint rc 0;
- secret-scan da árvore e do histórico ok;
- CI remoto **não** executado para estes commits.

**Abertos para decisão humana** (detalhe na revisão):
- ordem de integração: a #4 contém correções de código da #3, inclusive A1, e a recomendação é portá-las para a #3;
- homóglifos no orquestrador (Média);
- etapas por papel antes da S20 (Média, pré-requisito da D6);
- governança de testes de contrato e de arquivos do dashboard;
- persistência com a ADR 0007 proposta;
- `strict` na `main`;
- dispensa formal dos alertas restantes do CodeQL.

**Próximos passos D2–D11** (ordem do §0.7, sem mudança):
- D1: convite e identificação do revisor humano pelo usuário;
- depois, D4 e D5;
- depois, D2 e D3;
- D7, D8 e as etapas por papel (P1) e homóglifos (M1) como pré-requisitos da D6;
- D6 com SR-8;
- D10 e D11.
- D9 é independente.

### 0.9 Retomada do comando mestre (2026-12-23, madrugada) — revisões cruzadas processadas; S20 continua FECHADA

Base: 5A `6aca531` e 5B `cb1a488`. Nada foi enviado; o remoto continua em `c216307` e `8b67528`. O guia da revisão humana está em [`revisao-prs-3-4.md` §7](revisao-prs-3-4.md). As seções 0.1 a 0.8 ficam como histórico.

**Implementado e testado (local, com mutação morta em cada correção nova):**
- **5A**
  - homóglifos fora do mapa e preenchedores invisíveis (`2fe4e7e`);
  - snapshot com data no futuro (`2076dd1`);
  - governança da CSP e do teste do `check-bundle` (`fcb8123`);
  - casos de borda do `readRegular` (`3afa826`; corridas sem teste determinístico);
  - `--history` lê mensagens, tags e caminhos (`6aca531`).
- **5B**
  - P1, etapas por papel (`b3f7764`);
  - P7, código só em TTY (`5c7e5e4`);
  - P8, limpeza estável da sondagem (`34c09f1`);
  - revisão cruzada da 5B: M1, M2, L3, L4 e Info 6 (`457cf96`).
- Merge 5A→5B (`cb1a488`).

**Verificado:**

| Branch | Resultados |
|---|---|
| 5B | runtime 360 (358 ok); scripts 254 (252 ok); dashboard 89/89; Publisher 51/51; orquestrador 309/309; typecheck e lint ok; secret-scan (árvore e histórico) ok; adaptadores idênticos; builds DEMO e PUBLICADO com `check-bundle` ok |
| 5A | runtime 261 (260 ok); scripts 254; dashboard 79/79; orquestrador 309/309; Publisher 51/51 |
| Docker (`test:sandbox`) | 27/27 com a máquina ociosa; 24/27 sob carga paralela, falha fechada (registrado) |

**Proposto, não aplicado:**
- contrato 404 (`docs/propostas/contrato-404-tarefa.*`, com o teste de falha de armazenamento → 409);
- job Docker do CI (`docs/propostas/ci-sandbox-docker.md`; exige alterar `.github/**`);
- emenda da ADR 0003 sobre confusáveis (`docs/propostas/emenda-adr-0003-confusaveis.md`, atualizada);
- Info 5: status mostrando a etapa;
- serializar sondagens entre processos.

**Depende de decisão sua:**
1. Push das duas branches (o remoto não tem nenhuma destas correções).
2. Ratificar a emenda da ADR 0003, inclusive o efeito em palavras de outras escritas.
3. Ordem das etapas (Z12).
4. Proposta 404.
5. Job Docker do CI (`.github/**`).
6. D8: persistência e retenção. A compactação da ADR 0007 §8, alternativa A, **não** foi implementada; o `takeOps` só evita reter o histórico em memória.
7. Dispensas do CodeQL.
8. `strict` na `main`.
9. Identidade do aprovador.

**Pendente de revisão humana:** PRs #3 e #4 inteiras. Revisão de IA não é aprovação.

**Não executado:**
- D4 (Linux nativo com `git` e Docker): na imagem, as suítes dependentes de `git` falharam por falta do binário;
- CI remoto sobre estes commits (não há push).

**Inerte, aceito como Info:** o bundle PUBLICADO contém a marcação do painel de execução, sem endpoint (`/api/executions` é proibido pelo `check-bundle`); o painel só renderiza com o chat local.

A S20 permanece fechada e a execução real desabilitada até autorização expressa do usuário.

### 0.10 Auditoria completa do comando mestre (2026-12-28) — S20 continua FECHADA

Base: 5A `fd74398` e 5B `457dbec`, **enviadas ao remoto em 2026-12-28** por push normal, com autorização do usuário. Nenhum merge nem deploy.

**CI remoto em 2026-12-28:**

| Execução | Commit | Evento | Resultado |
|---|---|---|---|
| [`52293706852`](https://github.com/felipesilv0607-lab/agentes/actions/runs/52293706852) | 5B `457dbec` | `workflow_dispatch` | 5 jobs com sucesso; `deploy` ignorado |
| [`52293697459`](https://github.com/felipesilv0607-lab/agentes/actions/runs/52293697459) | 5A `fd74398` | `pull_request` (PR #3) | 5 jobs com sucesso; `deploy` ignorado |

Testes em Linux, sem falhas nem pulados: runtime 361 (5B) e 261 (5A), scripts 194 + 63, orquestrador 326, Publisher 53 (inclui o caso FIFO), dashboard 91 (5B) e 80 (5A).

**O check agregado "CodeQL" FALHA nas duas PRs**, por alertas abertos de severidade alta. Triagem de IA, sem dispensa:

| PR | Alerta | Local | Triagem |
|---|---|---|---|
| #3 | 11 | Publisher `store.ts:72` | O alerta antigo do `readRegular` foi recriado: o CodeQL não reconhece a conferência por `fstat` (dev/ino). Mitigado, com testes de corrida |
| #3 | 3 | `catalog.ts:61` | Mesmo padrão, mitigado por `fstat`, dev/ino e vínculo único |
| #4 | 10 | `loopContainer.ts:266` | Mesmo padrão, mitigado; residual do Windows descrito no código |
| #4 | 9 | `loopIsolationProbe.ts:34` | Teste que tenta escrever em `/tmp` de propósito, dentro do contêiner |
| #4 | 8 | `execution-contract.test.mjs:38` | Teste que só lê o próprio repositório |

Há mais três abertos, que nenhum dos dois checks conta: 5 (`journal.ts:473`), 6 e 7 (`agent-scope-check.mjs:340` e `385`). **Correção de 2026-12-28:** este texto os atribuía só à 5B. Os dois arquivos eram idênticos na 5A e não existem na `main`, então os alertas **entram pela PR #3**, cujo check não os mostra ([causa e proposta](propostas/codeql-cobertura.md)). Correção no §0.11.

Os §0.1 a §0.9 e os §1 a §8 ficam como histórico; onde divergirem, vale este. O §0.11 atualiza os alertas 5, 6 e 7 e os commits das branches.

**Afirmações antigas que não valem mais:**
- §1 "Bloco 5B BLOQUEADO: ADR 0004 não aceita": a rev. 2 foi aceita em 2026-12-23 e o 5B está implementado, com a S20 fechada.
- §1.2, passo 8 "Approval Service sem rota": a rota existe atrás de flag e responde 423.
- §0.9 "corridas do `readRegular` sem teste determinístico": agora têm.

**Correções desta etapa**

| Prioridade | ID | Problema | Evidência | Arquivos | Solução | Teste | Estado |
|---|---|---|---|---|---|---|---|
| P1 | AC-01 | Chaves privadas PGP, SSH2, PuTTY, age e PEM de outros tipos passavam nas quatro guardas | Reproduzido | `secret-scan.mjs`, `contentGuard.ts`, `changeset.ts`, Publisher `scan.ts` | Expressão ampliada; a varredura cobre também nomes de arquivo e ignora `replace` e `textconv` do Git | Suítes das quatro guardas; 3 mutações mortas nas opções do Git | TESTADO |
| P1 | AC-02 | Palavra inteira em outra escrita ou em símbolos sumia do plano | Reproduzido | `normalize.ts` | Vira pedido de esclarecimento | `properties.test.ts` (+17) | TESTADO |
| P1 | AC-03 | Diretório chamado `..nome` dentro do repositório era tratado como externo | Reproduzido | `config.ts`, `journal.ts`, `workspaceManager.ts`, `agent-scope-check.mjs` | `isInsideDir` compara o primeiro segmento | persistence, workspace, scope-check | TESTADO |
| P1 | AC-04 | Com o chat em falha fechada, cancelar uma execução respondia 503 | Leitura do código | `http/server.ts` (só 5B) | Só o cancelamento fica liberado | `executionHttp.test.ts` | TESTADO |
| P2 | AC-05 | Pedido preso ao runtime travava envio, aprovação e cancelamento na tela | Leitura do código | `RuntimeChatProvider.ts`, `RuntimeExecutionClient.ts` | Prazo de 20 s por pedido; o envio continua repetível com a mesma chave | `chat.test.ts`, `execution.test.ts` | TESTADO |
| P2 | AC-06 | Corridas do `readRegular` sem prova | §0.9 | Publisher `store.ts` | Pontos de observação só para testes | 3 mutações mortas; o caso FIFO passou no CI (Linux) | TESTADO |
| P2 | AC-07 | O detector da S20 não via `JSON.parse`, `Reflect.set`, atribuição nem campo de classe | Sonda com 13 formas, 9 sem alerta | `executionGate.test.ts` | 7 novos controles positivos; o comentário lista o que ele não prova | 7/7 | TESTADO |

**Pendentes**

| Prioridade | ID | Problema | Solução proposta | Depende de | Critério de aceitação | Estado |
|---|---|---|---|---|---|---|
| P0 | PD-01 | PRs #3 e #4 sem revisão humana (push feito em 2026-12-28) | Revisão (guia em `revisao-prs-3-4.md` §7) | Usuário | Aprovação humana registrada | BLOQUEADO |
| P1 | PD-02 | A #4 não dispara o workflow de CI (`deploy.yml` só reage a `pull_request` para `main`); as execuções dela foram manuais | Incluir a base `feat/block-5a` ou manter o disparo manual | Usuário (`.github/**`) | CI verde no SHA revisado | BLOQUEADO |
| P1 | PD-12 | Check "CodeQL" vermelho nas duas PRs | Dispensar os alertas mitigados com justificativa. 5, 6 e 7: corrigidos localmente (§0.11), à espera de push e nova análise | Usuário | Nenhum alerta alto sem decisão | BLOQUEADO |
| P1 | PD-13 | O CodeQL da PR #3 não cobre 74 arquivos de código | [`codeql-cobertura.md`](propostas/codeql-cobertura.md): análise completa da 5A por disparo manual | Usuário (push e disparo; `.github/**` só na opção 2) | Análise completa no SHA revisado | PROPOSTO |
| P2 | PD-14 | As instruções do Codex ainda mandam usar `check`, que agora nunca devolve 0. Falha fechada: o coordinator rejeita a saída 2 | Trocar por `run` nas instruções e adaptadores, e testar o `run` com o Codex real | Usuário (instruções dos agentes) | Tarefa real verificada com saída 0 | PROPOSTO |
| P2 | PD-15 | O item 4 da ADR 0001 diz que o verificador não recebe novas responsabilidades de proteção; o `run` confirma e força o encerramento do agente | Confirmar que o `run` cabe no papel de detecção auxiliar, ou movê-lo para outro script | Usuário (ADR aceita) | Decisão registrada | PENDENTE |
| P1 | PD-03 | Código de aprovação na rolagem do terminal | [`codigo-aprovacao-exposicao.md`](propostas/codigo-aprovacao-exposicao.md) | Usuário, antes da S20 | Alternativa escolhida | PROPOSTO |
| P1 | PD-04 | Isolamento medido só no Docker Desktop/WSL2 | Rodar `test:sandbox` em Linux nativo; job em `ci-sandbox-docker.md` | Usuário | Suíte completa em Linux | PENDENTE |
| P1 | PD-05 | `coordinator` e `developer` têm o mesmo `writeScope`; as instruções do coordinator dizem para não implementar ao delegar | Reduzir o do coordinator a documentação | Usuário (catálogo) | Escopo efetivo medido de novo | PROPOSTO |
| P2 | PD-06 | Catálogo e motor divergem: `apps/runtime/src/**` está no escopo de coordinator e developer, mas é governança e o motor recusa; o qa não alcança as suítes reais (`apps/dashboard/test/**`, `apps/runtime/test/**`), só testes novos em `scripts/` e em `apps/dashboard/src/`, onde não há nenhum | Alinhar o catálogo ao motor e decidir onde o qa escreve | Usuário (ADR 0005, G3 e Z5) | Catálogo igual ao motor | PROPOSTO |
| P2 | PD-07 | Emenda da ADR 0003 (confusáveis) sem ratificação | Ratificar o texto | Usuário | ADR atualizada | PROPOSTO |
| P2 | PD-08 | Contrato 404 | `contrato-404-tarefa.patch` | Usuário | Patch aplicado e testado | PROPOSTO |
| P2 | PD-09 | Persistência em claro, sem retenção | D8 | Usuário | Decisão registrada | PENDENTE |
| P3 | PD-10 | O cancelamento divide o limite de 30 escritas por minuto com as demais rotas | Cota própria para cancelar | Antes da S20 | Teste com a cota esgotada | PENDENTE |
| P3 | PD-11 | Duplicações abaixo | Consolidar depois do merge | PD-01 | Sem mudança de comportamento | PENDENTE |

**Os nove agentes** (catálogo, instruções e decisão real do motor sobre os arquivos rastreados)

Comum a todos: recebem tarefa só do coordinator, nenhum publica nem faz commit, e nenhum executa hoje (S20 fechada). Erros e resultados seguem o contrato de `packages/contracts/src/execution.ts`, igual para todos. O campo "Arquivos" conta os existentes que o motor deixaria escrever num workspace isolado.

| Agente | Responsabilidade | Modo | Arquivos | Avaliação |
|---|---|---|---|---|
| coordinator | Dividir, delegar, consolidar | workspace-write | 77 | **Incoerente:** mesmo escopo do developer, embora não deva implementar ao delegar (PD-05) |
| developer | Implementar no escopo definido | workspace-write | 77 | Coerente, exceto `apps/runtime/src/**` sem efeito (PD-06) |
| code-reviewer | Revisão independente | read-only | 0 | Coerente. A frase "a menos que seja solicitado" sobre corrigir não tem efeito: o motor nega |
| security-reviewer | 16 categorias da baseline | read-only | 0 | Coerente. Sobrepõe segurança com o code-reviewer, de propósito |
| architect | Decisões e contratos | read-only | 0 | Coerente. Entrega o texto; o documentation-engineer registra |
| qa-engineer | Testes e casos negativos | tests-only | 0 | **Limitado:** cria testes novos, não mexe nas suítes existentes (PD-06) |
| devops-engineer | Workflows de CI | ci-cd-without-publish | 0 | Coerente: `.github/**` exige concessão explícita da tarefa |
| documentation-engineer | README e docs | docs-only | 18 | Coerente. Escopo contido no do developer |
| accessibility-ux-reviewer | WCAG 2.1 AA e consistência | read-only | 0 | Coerente |

Sem dono no catálogo: `apps/publisher/**` e `packages/**`. Mudanças ali são humanas ou desta manutenção.

**Duplicações**

| O quê | Onde | Decisão |
|---|---|---|
| Padrões de segredo | 4 guardas | **Manter**: camadas independentes; quem muda uma muda as quatro |
| Contenção de caminho | `isInsideDir` no runtime e `isInside` no scope-check | **Manter**: o verificador não deve depender do código que verifica |
| Limites | Coordinator e `dockerRunner` | **Manter**: defesa em profundidade |
| `isInside` | Dois arquivos do Publisher | Consolidar |
| `samePath` | Catálogo, Workspace Manager e Publisher | Consolidar dentro de cada app |
| Leitura de flag | `parseFlag` e `parseChatEnabled` | Consolidar |
| `isoSeconds` | Servidor, Coordinator e gateway | Consolidar |
| Cabeçalhos de escrita | Rotas de chat e de execução | Consolidar, com os testes das duas |
| Leitura segura | `readRegular`, `readCatalogFile` e `readStable` | Manter: apps diferentes, e o verificador é copiado como arquivo único, sem importar nada do repositório. Dentro dele há uma só implementação |
| Correções repetidas entre branches | Matriz abaixo | Manter: evitá-las exigiria merge ou reescrita |

**Reconciliação 5A × 5B** (nenhum merge ou rebase nesta etapa)

| Correção | Origem | Commit | Destino | Testada? | No HEAD da 5B? |
|---|---|---|---|---|---|
| Chaves RSA/OPENSSH na varredura | 5B | `06a8ea8` | 5A `6138607` | Sim | Sim |
| TOCTOU do `readRegular` | 5B | `8f84e88` | 5A `a8a39c3` | Sim | Sim |
| `takeOps` | 5B | `5eb6088` | 5A `7017d6e` | Sim | Sim |
| Relógio que volta | 5B | `eb1cbbd` | 5A `c07ae06` | Sim | Sim |
| Journal fechado na falha | 5B | `85376ea` | 5A `c8cc9e5` | Sim | Sim |
| Demais correções da 5A até `6aca531` | 5A | §7.1 do guia | 5B pelos merges `fddff7d` e `cb1a488` | Sim | Sim |
| AC-02 | 5A | `ad41ea4` | 5B `944417f` | Sim | Sim |
| AC-03 | 5A | `260f541` | 5B `c46f984` | Sim | Sim |
| AC-01 | 5A | `e24e486` | 5B `f392a02` | Sim | Sim |
| AC-06 | 5A | `6eadd3b` | 5B `81d3cf7` | Sim | Sim |
| AC-05 (chat) | 5A | `fd74398` | 5B `b14af20` | Sim | Sim |
| CodeQL 5 | 5A | `04b726e` | 5B `362627b` | Sim | Sim |
| CodeQL 6 e 7 | 5A | `bdba95b` | 5B `ed30564` | Sim | Sim |
| AC-04, AC-05 (execução), AC-07 | 5B | `a7e4588`, `76f0304`, `f9c4c56` | Só 5B: o código não existe na 5A | Sim | Sim |

Os pares AC foram levados com `cherry-pick -x`. *(Corrigido no §0.12: o merge 5A→5B teve cinco conflitos.)*

**Verificado (local, Windows 11, Node 24.15):**

| Suíte | 5A `fd74398` | 5B |
|---|---|---|
| runtime | 261 (260 ok, 1 pulado) | 361 (359 ok, 2 pulados), sobre `76f0304` |
| scripts | 257 (255 ok, 2 pulados) | 257 (255 ok, 2 pulados) |
| orquestrador | 326/326 | 326/326 |
| dashboard | 80/80 | 91/91 |
| Publisher | 53 (52 ok, 1 pulado) | 53 (52 ok, 1 pulado) |
| typecheck, lint | ok | ok |
| secret-scan com histórico, adaptadores | ok | ok |
| builds DEMO e PUBLICADO com `check-bundle`; build `runtime` recusado | não executado | ok |
| `npm audit` (runtime, dashboard) | não executado | 0 vulnerabilidades |
| Docker real (`test:sandbox`) | não executado | 27/27, sem contêiner restante, sobre `76f0304` |

`f9c4c56` muda só `executionGate.test.ts`: depois dele rodaram esse arquivo (7/7), o typecheck do runtime e o lint.

**Limites desta auditoria:** as ADRs 0001 a 0007, `bloco-5b-preparacao.md`, o roadmap e o project-map foram consultados por busca e por trechos, não lidos por inteiro. A inspeção visual da interface não foi refeita. Auditoria de IA não é aprovação.

### 0.11 Alertas 5, 6 e 7 do CodeQL (2026-12-28) — S20 continua FECHADA

**Estado: correções IMPLEMENTADAS e TESTADAS localmente, sem push.** No GitHub os três alertas continuam **abertos**; só uma nova análise pode fechá-los. A regra `js/file-system-race` pode continuar apontando a leitura do verificador: ela não reconhece a conferência pelo descritor (é o caso do alerta 11). Nenhum alerta foi dispensado.

| Alerta | Causa | Correção | Commits (5A / 5B) |
|---|---|---|---|
| 5 | O `VACUUM INTO` gravava direto no destino. Um arquivo vazio plantado recebia as conversas, e um hardlink ou link simbólico as levava para fora antes da recusa. No Linux o backup saía 0644 | Cópia feita e conferida em pasta 0700 dentro dos dados; publicação em arquivos criados com exclusividade, 0600, usados só pelo descritor; falha desfaz tudo. O banco restaurado também é 0600 | `04b726e` / `362627b` |
| 6 e 7 | `lstat` e leitura pelo nome. Um processo sincronizado com as duas passagens escondia arquivo, `.git/config` ou junction, com saída 0 | Leitura única `readStable`, pelo descritor, com identidade conferida antes e depois; as passagens comparam também versões; hardlink novo é violação | `bdba95b` / `ed30564` |
| 6 e 7 | Alteração depois da última leitura | Subcomando `run`: o sistema confirma que não resta processo do agente antes da leitura. `check` nunca mais devolve 0 | os mesmos |

**Evidência local**

| Verificação | Resultado |
|---|---|
| Testes novos do backup contra o código antigo | 3 falham, como esperado; com a correção, passam |
| Mutações | 17 de 17 mortas (7 no backup, 10 no verificador) |
| Linux (contêiner descartável, usuário comum) | persistência 26/26 e verificador 73/73, sem pulados. Contêiner sem o seccomp padrão, que proíbe namespaces |
| Regressão da 5A (Windows) | runtime 266 (2 pulados), scripts 194 (2 pulados) + 73 (1 pulado), orquestrador 326, dashboard 80, Publisher 53 (1 pulado) |
| Regressão da 5B (Windows) | runtime 366 (3 pulados), scripts 194 (2 pulados) + 73 (1 pulado), orquestrador 326, dashboard 91, Publisher 53 (1 pulado) |
| Sandbox Docker (5B) | 27/27 |
| Nas duas | typecheck, lint, builds DEMO e PUBLICADO, `check-bundle`, varredura de segredos (árvore e histórico) e `npm audit` sem erro |

**Riscos residuais**
- Processo com a **mesma conta**: lê o banco original, altera o backup depois de publicado e pode atacar o verificador. O manifesto do backup não é assinado.
- Backup no Windows: quem lê é definido pela ACL da pasta de destino.
- Runtime morto no meio do backup: pode sobrar uma pasta `.backup-*` nos dados, com uma cópia das conversas.
- `run` não alcança trabalho entregue a serviços externos (WMI, Agendador de Tarefas, systemd, Docker) e **não foi testado com o Codex real**.
- Linux que proíbe namespaces a usuários comuns (padrão do Ubuntu 24.04): `run` recusa com saída 2, e no CI os testes dele podem ser pulados.
- Windows sem privilégio não cria link simbólico de arquivo: esses casos só foram exercitados no Linux.

A revisão adversarial foi feita pelo mesmo modelo que escreveu o código. **Não substitui revisão humana.**

### 0.12 Finalização: estado atual e plano único (2026-12-28) — S20 continua FECHADA

Atualizado em 2026-12-29, depois do envio das duas branches e da correção local da PD-20.

**Este é o estado vigente e o único plano ativo.** Substitui a tabela "Pendentes" do §0.10 e prevalece sobre os §0.1 a §0.11 e §1 a §8, que ficam como histórico.

#### Estado das branches

| Branch | No GitHub, desde 2026-12-29 | Antes do envio |
|---|---|---|
| `feat/block-5a` (PR #3) | `a29ae92` | `fd74398` |
| `feat/block-5b` (PR #4) | `be26e7d` | `457dbec` |

Envio normal, sem force, com autorização do usuário. Nenhum merge de PR e nenhum deploy.

**Commits locais, sem push:**

| Branch | Commits |
|---|---|
| `feat/block-5a` | `446334a`, `8efb849`, `e8b1d9b` (PD-20) |
| `feat/block-5b` | `d1cea5a` (documentos), `dbb56ed` (merge da 5A, pais `d1cea5a` e `e8b1d9b`, sem conflito) e o commit que traz este texto |

Referências anteriores: `backup/pre-merge3-5a-20261229` e `backup/pre-merge3-5b-20261229`.

#### PD-20: restauração do journal (corrigida localmente em 2026-12-29)

| Defeito | Causa | Correção |
|---|---|---|
| Banco errado era aceito com restauração pendente | O marcador era um arquivo vazio, e só se conferia se o banco existia com mais de 0 byte | O marcador registra o SHA-256 do banco restaurado e do anterior; qualquer outro é recusado |
| Falha ao restaurar por cima de um banco desconhecido o tornava aceito | O marcador saía sempre que havia um banco no lugar | O marcador registra que o banco não era conhecido e fica |
| Versão antiga criava banco vazio sem marcador, e a nova o aceitava | Só a ausência de banco era olhada | Banco com zero linhas ao lado de rastros de restauração é recusado |
| Desfazer a troca podia pôr o banco anterior ao lado do WAL de outro, ou apagar dados gravados por versão antiga | A volta não olhava o WAL, e a cópia era apagada só pelo inode | A volta para se houver WAL alheio; cópia alterada fica |
| No Linux, versão antiga aberta na janela da troca gravava no banco preservado | A trava do banco era solta antes de renomear | A trava é mantida até o banco sair do lugar |
| WAL de um banco de 0 byte era apagado pelo SQLite | Só banco ausente era conferido | `orphan-wal` também nesse caso |
| Cópia `.restore-*` abandonada e, por instantes, com o modo do backup | Falhas fora do trecho que limpava; cópia criada antes de ajustar o modo | Criada 0600 e removida em qualquer falha |
| Restauração boa terminava em erro se o marcador não saísse | Erro da limpeza substituía o resultado | Termina bem, com aviso; a próxima abertura confere e tenta de novo |
| "Em uso" para banco ou trava corrompidos e falta de acesso | Um código só para todos os erros | Um código por causa, com procedimento no runbook |

**Provas:** 24 testes novos. Um roteiro que não depende da ordem interna das operações reproduziu oito defeitos em `a29ae92` no Windows e nove no Linux; com a correção, nenhum. O WAL alheio na volta foi provado por teste e mutação no Linux. As 27 mutações pontuais foram mortas; três delas só no Linux, porque testam comportamento POSIX. Um processo real foi morto antes e depois de cada operação de arquivo do Node: 92 pontos no Windows e 128 no Linux, nenhum com banco errado. Ensaio com o código real de `fd74398` e `a29ae92` no Windows.

#### CI e CodeQL remotos (2026-12-29)

| Execução | Evento | Commit | Jobs |
|---|---|---|---|
| [52536508269](https://github.com/felipesilv0607-lab/agentes/actions/runs/52536508269) | PR #3 | `a29ae92` | Todos com sucesso; `deploy` pulado |
| [52536663930](https://github.com/felipesilv0607-lab/agentes/actions/runs/52536663930) | Manual, 5A | `a29ae92` | Todos com sucesso; `deploy` pulado |
| [52536596844](https://github.com/felipesilv0607-lab/agentes/actions/runs/52536596844) | Manual, 5B | `be26e7d` | Todos com sucesso; `deploy` pulado |

- **O check separado "CodeQL" falha nas duas PRs:** alertas 3 e 11 na #3; 9 e 10 na #4.
- **Cobertura:** as análises manuais leram todos os arquivos TypeScript e JavaScript (171 na 5A, 207 na 5B). A análise da PR #3 continua limitada a 119 arquivos do diff.
- **Testes pulados:** 2 dos 73 do verificador de escopo, nas três execuções. São os que provam o encerramento do agente: o runner não permite namespace de PID (PD-17). Nas demais suítes, nenhum.

**Merge local da 5A na 5B (PD-16): feito em 2026-12-28, com autorização do usuário; enviado em 2026-12-29.** Commit `a909e99`, pais `015dbe5` (5B) e `3c55686` (5A). Os HEADs anteriores estão em `backup/pre-merge-5b-20261228` e `backup/pre-merge-5a-20261228`.

| Conflito | Resolução | Conferência |
|---|---|---|
| `storage/journal.ts`, `persistence.test.ts`, ADR 0007, `agent-scope-check.mjs` | Versão da 5A | A 5B estava idêntica a `bdba95b`, base da mudança da 5A; o resultado é igual ao arquivo da 5A |
| `ioBoundary.test.ts` | União das duas listas. Da 5A vêm `readdirSync` (linha em conflito), `pathToFileURL` e as seis entradas de `leftovers.ts` | Por programa: 78 entradas na 5A, 96 na 5B, 104 na união; nenhuma falta, sobra ou se repete |

O resultado difere da 5B anterior exatamente nos 22 arquivos que a 5A mudou, com as mesmas linhas.

**Defeitos achados na revisão de `a909e99` e corrigidos na 5A.** Os dois vinham da 5A, não do merge.

| | Defeito A (`9c1fb20`) | Defeito B (`3c55686`) |
|---|---|---|
| Causa | A limpeza media a idade pela data de conteúdo. No Windows, a cópia da restauração herda a data do backup. A restauração não segurava nenhuma trava | A conferência do XML estava no comando `snapshot`, que não usa o PowerShell |
| Efeito | `leftovers --remove` podia apagar a cópia de uma restauração em andamento. A troca falhava no meio e o runtime abria um banco vazio | O teste passava sem a correção do `run` |
| Correção | `a3653f5`: trava do diretório de dados, nova conferência antes da troca, troca desfeita em caso de falha, marcador `.restore-pending` e idade pela data mais recente | `a29ae92`: o teste exige que o terminal do `run` tenha só o que o agente escreveu |
| Prova | Nove testes novos, todos reprovados pelo código antigo; 11 mutações pontuais mortas; restauração real pausada em três pontos | Sem a correção do `run`, falha com o XML |

**Segundo merge local da 5A na 5B: `8fea28b`**, pais `d62c403` e `a29ae92`, sem conflito; enviado em 2026-12-29. Mudou só os cinco arquivos das correções, com as mesmas linhas. Referências: `backup/pre-merge2-5b-20261228` e `backup/pre-merge2-5a-20261228`.

As PRs #1, #3 e #4 estão abertas, sem nenhuma revisão humana. A #3 e a #4 são rascunhos. O repositório tem **um só colaborador, que é o autor**: hoje ninguém pode dar a aprovação que a `main` exige.

#### O que mudou nesta etapa

| Correção | Commit | Branch | Prova |
|---|---|---|---|
| Sobras de backup e restauração interrompidos têm limpeza segura | `9c1fb20` | 5A e 5B | Processos mortos no meio; 12 mutações mortas |
| Restauração interrompida fazia o runtime criar um banco vazio, sem aviso | `9c1fb20` | 5A e 5B | Agora recusa iniciar |
| Instruções do Codex mandavam usar `check`, que nunca devolve 0 (PD-14) | `173ad6a` | 5A e 5B | Comandos reais num clone descartável |
| `run` despejava XML do PowerShell no terminal | `3c55686`; teste em `a29ae92` | 5A e 5B | O teste original não provava nada; o novo falha sem a correção |
| Limpeza podia apagar uma restauração em andamento, e a falha virava banco vazio | `a3653f5` | 5A e 5B | Ver o defeito A, acima |
| Cancelar execução dividia a cota de taxa com outras rotas (PD-10) | `a915463` | só 5B | O teste falha no código antigo |
| Alerta 8 do CodeQL (arquivo de teste) | `865f7c5` | só 5B | Suíte; alerta fechado na análise da 5B, ainda aberto na 5A |
| Painel de execução aparecia sem estilo | `8e574d4` | só 5B | Visto antes e depois no Edge |
| O Model Gateway aceitava 11 formatos de credencial que a varredura já conhecia; changeset e Publisher, quase o mesmo | `139d92b`, `71b1cf2` | só 5B | Teste de paridade falha com cada guarda antiga |

O commit `139d92b` foi criado com o teste de custo falhando; `71b1cf2` corrige. Só o conjunto dos dois é válido.

#### Testes sobre `dbb56ed` (5B integrada)

| Suíte | Windows 11 | Linux (contêiner descartável) |
|---|---|---|
| runtime | 405: 399 ok, 6 pulados | 405 ok |
| scripts | 197: 195 ok, 2 pulados | 197 ok |
| verificador de escopo | 73: 72 ok, 1 pulado | 73 ok |
| orquestrador | 326 ok | 326 ok |
| dashboard | 91 ok | 91 ok |
| Publisher | 53: 52 ok, 1 pulado | 53 ok |
| Docker (`test:sandbox`) | 27 ok | não executado em Linux nativo |

- **Pulados no Windows:** link simbólico sem privilégio, FIFO e permissões POSIX. Todos rodaram no Linux.
- **O Linux rodou sem o seccomp padrão do Docker**, que proíbe os namespaces usados pelo `run`.
- **Também ok no Windows:** typecheck, lint, builds DEMO e PUBLICADO, `check-bundle`, varredura de segredos (árvore e histórico) e `npm audit`.
- **5A em `e8b1d9b`:** no Windows, sem falha (runtime 304, scripts 195, orquestrador 326, dashboard 80, Publisher 53). No Linux, só as suítes de persistência e restauração. O verificador de escopo não mudou desde `a29ae92` e não foi repetido na 5A.
- **Falha intermitente:** `chat-guard.test.ts` do Publisher falhou uma vez, sem mensagem, com outras suítes em paralelo. Passou nas 61 repetições seguintes, 58 delas sob carga. Causa **não comprovada** (PD-19).

#### Interface

Inspecionada no Edge, sem tela visível, com runtime e snapshot reais. DEMO foi vista também em 390 px. Sem erro no console, sem rolagem horizontal, sem token na página, no armazenamento ou nos pedidos do navegador.

- **LOCAL:** conversa → plano → preparar → aprovar (recusado pela S20) → cancelar → runtime derrubado, com o aviso de "último estado conhecido".
- **PUBLICADO:** sem conversas e sem execução.
- **Não verificado:** leitor de tela, outros navegadores, uso por uma pessoa.

#### Alertas do CodeQL (7 abertos em 2026-12-29; nenhum dispensado)

| Alerta | Severidade | Local | Classificação | Situação |
|---|---|---|---|---|
| 5 | Alta | `journal.ts:473` | Real | Corrigido; fechado pela análise |
| 6, 7 | Alta | `agent-scope-check.mjs:340`, `385` | Real | Corrigidos; fechados pela análise |
| 8 | Alta | `execution-contract.test.mjs:38` | Teste que só lê o repositório | Fechado na 5B; aberto na 5A (linha 25), porque `865f7c5` só existe na 5B |
| 13 (novo) | Alta | `journal.ts:807` | Vem de `a3653f5`. Mitigado: conteúdo conferido por SHA-256, também depois da troca | O trecho foi reescrito em `446334a`; falta nova análise |
| 12 (novo) | Média | `agent-scope-check.test.mjs:1278` (5A), `1280` (5B) | Teste que monta código com um caminho temporário próprio. Triagem preliminar: sem entrada externa | Decisão sua |
| 3 | Alta | `catalog.ts:61` | Mitigado: `fstat`, mesma identidade, vínculo único | Decisão sua |
| 11 | Alta | Publisher `store.ts:72` | Mitigado, com testes de corrida | Decisão sua |
| 10 | Alta | `loopContainer.ts:266` | Mitigado. Residual no Windows: troca dupla de diretório por quem já escreve no código do runtime | Decisão sua |
| 9 | Alta | `loopIsolationProbe.ts:34` | Teste que tenta escrever em `/tmp` de propósito, dentro do contêiner | Decisão sua |

#### Agentes: o que o motor decide de fato

Medido com o Permission Engine sobre os 297 arquivos rastreados em `a915463`. **Hoje nenhum agente escreve nada.** A coluna "Escreveria" supõe o isolamento ligado. Para todos: leitura dos arquivos do projeto permitida (segredos negados); comandos, rede, modelos e publicação negados; repositório original nunca é alterado.

| Agente | Escreveria | Restrição ou divergência |
|---|---|---|
| coordinator | 79 arquivos | Mesmo escopo do developer, mas não deveria implementar (PD-05) |
| developer | 79 arquivos | O catálogo cita `apps/runtime/src/**`; o motor recusa (PD-06) |
| documentation-engineer | 20 arquivos | Coerente |
| qa-engineer | 0 existentes; só testes novos em `scripts/` e `apps/dashboard/src/` | Não alcança `apps/dashboard/test/` nem `apps/runtime/test/` (PD-06) |
| devops-engineer | 0 | `.github/**` só com concessão da tarefa |
| code-reviewer, security-reviewer, architect, accessibility-ux-reviewer | 0 | Coerentes |

#### Componentes

| Componente | Estado | Falta para concluir |
|---|---|---|
| Catálogo, nove agentes e adaptadores | Testado. O catálogo é neutro | PD-05, PD-06 |
| Orquestrador | Testado. É componente do runtime, não um décimo agente | PD-07 |
| Model Gateway | Testado só com provedores simulados; desligado por padrão, sem rota | Decisão sobre provedores (Z9) |
| Permission Engine | Testado; consultado antes de cada ferramenta de arquivo | Execução real |
| Eventos, conversas, idempotência e journal | Testado; persistência desligada por padrão | PD-09 |
| Coordinator de execução, aprovação e laço | Testado com simuladores e com Docker | S20 (PD-03, PD-04) |
| Workspace, changeset e sandbox | Testado no Docker Desktop | PD-04 |
| Runtime REST/SSE | Testado | PD-08 |
| Dashboard | Testado e inspecionado por IA | Inspeção humana |
| Publisher | Testado em ensaio, sem token de escrita; nada publicado | Repositório de dados |
| Verificador e governança | Testado | PD-15, PD-17 |
| CI e proteção da `main` | Verificado no GitHub | PD-01, PD-02, PD-13 |

#### Cenários de execução (simuladores, S20 fechada)

| Cenário | Coberto em |
|---|---|
| Ciclo completo; código errado ou reutilizado; plano ou hash alterado; aprovação vencida; cinco tentativas | `executionCoordinator.test.ts`, `approval.test.ts` |
| Orçamento e tempo-limite; cancelamento em cada estado; concorrência entre conclusão e cancelamento | `executionCoordinator.test.ts` |
| Falha ou silêncio do sandbox; parada não confirmada; runtime encerrando | `executionCoordinator.test.ts`, `sandboxRunner.test.ts` |
| Rede, memória, processos, disco e órfãos | `sandbox.docker.ts`, `loopContainer.docker.ts` |
| Cancelar com o chat em falha ou com as cotas esgotadas | `executionHttp.test.ts` |
| Falha de armazenamento; processo morto no meio de backup ou restauração | `persistence.test.ts` |

**Limite:** execuções não são gravadas no journal. Depois de um reinício, a trilha delas se perde (D8).

#### ADRs

| ADR | Estado | Implementação | Divergência | Decisão sua |
|---|---|---|---|---|
| 0001 | Aceita | Sim | O `run` controla processos, o que o item 4 não previa | PD-15 |
| 0002 | Aceita | Sim, em ensaio | Nenhuma encontrada | Repositório de dados |
| 0003 rev. 6 | Aceita | Sim | O roteador trata letras parecidas de outras escritas além do texto aceito | PD-07 |
| 0004 rev. 2 | Aceita, S20 fechada | Sim | O laço usa contêiner, não processo local | D2, antes da S20 |
| 0005 | Proposta | Já aplicada no motor | Catálogo e motor divergem | PD-06 |
| 0006 | Proposta | Sim, desligada | Sem prova em Linux nativo | PD-04 |
| 0007 | Proposta | Sim, desligada | Sem criptografia nem retenção | PD-09 |

#### Plano único

Todos os itens abaixo dependem de você, exceto PD-11 e PD-19.

| Prioridade | ID | O que falta | Dependência | Arquivos | Critério de aceitação | Estado |
|---|---|---|---|---|---|---|
| P0 | PD-01 | Revisão humana das PRs #1, #3 e #4, e um revisor com acesso de escrita que não seja o autor | — | — | Aprovação registrada | BLOQUEADO |
| P0 | PD-12 | Decidir os alertas 3, 9, 10, 11, 12 e 13, e se a correção do 8 vai para a 5A | — | — | Nenhum alerta alto sem decisão | BLOQUEADO |
| P1 | PD-02 | A PR #4 não dispara o CI sozinha | — | `.github/**` | CI verde no SHA revisado | BLOQUEADO |
| P1 | PD-20 | Enviar e revisar a correção da restauração do journal (feita localmente) | Sua autorização de push | `storage/journal.ts` | CI e CodeQL no SHA enviado; revisão humana | CORRIGIDO E TESTADO LOCALMENTE |
| P1 | PD-17 | Os testes de encerramento são [pulados no Ubuntu do CI](propostas/ci-namespaces-linux.md) (confirmado em 2026-12-29) | — | `.github/**` | 73 testes sem pulados | PROPOSTO |
| P1 | PD-15 | [Papel do `run`](propostas/papel-do-run.md) na ADR 0001 | — | ADR 0001 | Decisão registrada | PROPOSTO |
| P1 | PD-05 | Reduzir a escrita do coordinator a documentação | — | `agents.json` | Escopo medido de novo | PROPOSTO |
| P1 | PD-06 | Alinhar catálogo e motor; decidir onde o qa escreve | ADR 0005 | `agents.json`, `governance.ts` | Catálogo igual ao motor | PROPOSTO |
| P2 | PD-03 | [Código de aprovação](propostas/codigo-aprovacao-exposicao.md) na rolagem do terminal | — | `announce.ts` | Alternativa escolhida, antes da S20 | PROPOSTO |
| P2 | PD-04 | Sandbox em Linux nativo | — | `.github/**` | `test:sandbox` completo | PENDENTE |
| P2 | PD-09 | Criptografia, retenção e execuções no journal | ADR 0007 | `storage/**` | Decisão registrada | PENDENTE |
| P2 | PD-07 | Ratificar a emenda da ADR 0003 | — | ADR 0003 | ADR atualizada | PROPOSTO |
| P2 | PD-08 | Contrato 404 | — | `contrato-404-tarefa.patch` | Patch aplicado e testado | PROPOSTO |
| P2 | PD-18 | Tarefa real do Codex, com modelo, sob o `run` | PD-15 | — | Saída 0 numa tarefa real | PENDENTE |
| P3 | PD-19 | Falha intermitente do `chat-guard.test.ts` | — | Publisher `test/` | Causa encontrada | PENDENTE |
| P3 | PD-11 | Duplicações do §0.10 | PD-01 | §0.10 | Sem mudança de comportamento | PENDENTE |

Concluídos: PD-10, PD-13 (repetir a cada novo SHA a revisar), PD-14 e PD-16.

#### Antes de integrar

1. Revisar os merges `a909e99`, `8fea28b` e `dbb56ed` e as correções `a3653f5`, `a29ae92` e `446334a`.
2. Autorizar o push da PD-20 e repetir a análise completa nas duas branches: a de 2026-12-29 cobre `a29ae92` e `be26e7d` (`gh workflow run deploy.yml --ref <branch>`).
3. Decidir os alertas (PD-12) e os testes pulados no CI (PD-17).
4. Revisar e integrar nesta ordem: **#1, #3, #4**. A #3 contém todos os commits da #1. A #4 depende da #3.
5. Usar merge commit. Squash ou rebase da #1 ou da #3 reescreve os commits e cria conflitos na seguinte.
6. Depois da #3, mudar a base da #4 para `main`. Aí o CI dela passa a rodar sozinho.
7. A #3 sozinha leva à `main` as guardas de credencial antigas: a correção (`139d92b`, `71b1cf2`) está só na 5B.

#### Critérios de prontidão para produção

| Critério | Situação |
|---|---|
| Nenhuma vulnerabilidade P0/P1 conhecida sem tratamento | **Não atendido**: PD-20 corrigido só localmente; alertas altos sem decisão (PD-12) |
| CodeQL corrigido ou avaliado por você | **Não atendido** (PD-12) |
| Varredura de segredos | Atendido |
| Permissões aplicadas | Parcial: decisão testada; sem execução real |
| Encerramento comprovado de processos | Atendido nos limites do `run`, em teste local; no CI os dois testes são pulados (PD-17) |
| Isolamento do sandbox | Parcial: só Docker Desktop |
| Cancelamento e recuperação | Atendido com simuladores e Docker |
| Publisher não expõe dado privado | Atendido em ensaio |
| Interface reflete o runtime | Atendido em inspeção de IA |
| Persistência e backup com política definida | **Não atendido** (PD-09) |
| Testes em Windows e Linux | Atendido nas duas branches; sandbox só no Docker Desktop |
| ADRs e código coerentes | **Não atendido** (PD-06, PD-07, PD-15) |
| CI validado | Parcial: jobs com sucesso em `a29ae92` e `be26e7d`; check "CodeQL" falha e 2 testes pulados. Commits da PD-20 ainda sem CI |
| PRs prontas para revisão | Código enviado e analisado; falta um revisor (PD-01) |

**O projeto não está pronto para produção.**

#### Riscos residuais

- Um processo com a mesma conta do usuário lê o banco e pode atacar o verificador.
- O `run` não alcança trabalho entregue a outros serviços (Agendador de Tarefas, WMI, systemd, Docker).
- Com a persistência ligada, as conversas ficam em claro no disco. No Windows, a permissão da pasta define quem lê.
- Versão antiga do código não conhece o marcador nem, antes de `a3653f5`, a trava: iniciada sobre um banco desconhecido, ela o abre. No POSIX, um banco vazio que ela crie no instante entre conferir o destino e renomear seria sobrescrito.
- A trava do diretório de dados só vale entre processos deste código na mesma máquina. Outro programa não a respeita. Pasta de rede montada com letra não é detectada nem suportada.
- Queda de energia no meio da restauração: a ordem das renomeações no disco depende do sistema de arquivos. Não testado.
- As guardas de credencial só pegam formatos conhecidos e sem codificação.

#### Limites desta auditoria

- **Lidas por inteiro:** ADRs 0001, 0002, 0005, 0006 e 0007, e a 0004 quase toda. **Só em partes:** ADR 0003 e sua revisão técnica, `bloco-5b-preparacao.md`, roadmap, project-map, `ci-sandbox-docker.md`, este plano, a matriz e o guia das PRs.
- **Código não relido nesta etapa:** painéis e provedores do dashboard e as regras do orquestrador; valem os testes deles.
- As revisões foram feitas pelo mesmo modelo que escreveu o código. **Não substituem revisão humana.**

## 1. Onde o produto está

| Camada | Estado |
|---|---|
| Blocos 1–4 (catálogo neutro, contratos, runtime local, Model Gateway, observabilidade, Publisher, dashboard) | IMPLEMENTADOS e TESTADOS; integrados em `feat/runtime-blocks-1-2` (PR #2, merge commit `94add72`) e validados no CI remoto até 2026-12-15; **não integrados na `main`**: dependem de revisão humana e do merge da PR #1 (`feat/runtime-blocks-1-2` → `main`, aberta, `4a8556b`). *(Corrigido em 2026-12-19, achado F2: a versão anterior afirmava, por engano, integração na `main`.)* |
| Bloco 5A (chat, orquestrador determinístico, plano, tarefas `planned`/`cancelled`, rotas HTTP atrás de flag, interface do chat) | IMPLEMENTADO, TESTADO localmente e **VERIFICADO no CI remoto no evento `pull_request`** (run `50422576393`); **aguarda revisão humana**; não integrado na `main`. *(Atualizado em 2026-12-21, D-A: `feat/block-5a` foi enviada em 2026-12-19 — cabeça remota `ba1aa10` — e é a cabeça da **PR #3**, em rascunho para a `main`, `REVIEW_REQUIRED`, sem revisão; a PR #3 contém também os commits da PR #1. Texto de 2026-12-19, superado quanto a push e PR:)* Está só na branch local `feat/block-5a` (nunca enviada), que descende de `feat/runtime-blocks-1-2`; **não faz parte da PR #1** e ainda não há PR que o cubra. *(Corrigido em 2026-12-19, F2: antes dizia "PR #1 aberta".)* |
| Governança (fonte única, G3, G4, G7, G8), Workspace Manager, changeset, Approval Service, Sandbox Runner Docker | IMPLEMENTADOS e TESTADOS, **sem chamador de produção**; execução real desligada |
| CI com separação entre testes e artefato (P1 (CI), ADR 0005, seção 5B) e sem duplicata (M3) | IMPLEMENTADOS; **VERIFICADOS no CI remoto no evento `pull_request`** (run `50422576393`, 2026-12-19, PR #3 em rascunho); evento `push` na `main` (envio do artefato e deploy) pendente de merge. *(Registro anterior: "não verificados no CI remoto".)* |
| Bloco 5B (execução controlada) | **BLOQUEADO**: ADR 0004 não aceita; Tool Registry e Execution Coordinator não existem |
| Bloco 6 (sandbox) | **PARCIAL** (seção 5) |
| Bloco 7 (persistência e produção) | **Persistência local IMPLEMENTADA e TESTADA (2026-12-23)**, opcional (`AGENTES_RUNTIME_DATA_DIR`), ADR 0007 proposta; produção (TLS, exposição em rede, PostgreSQL) não iniciada (seção 0 e seção 6) |

### 1.1 Ensaio integrado local (2026-12-18)

Runtime real iniciado como processo separado (`node --disallow-code-generation-from-strings src/main.ts`), só em `127.0.0.1`, chat ligado por variável de ambiente, tokens aleatórios descartáveis. **15/15 verificações** (VERIFICADO, local):

1. `/api/status` com token de leitura; sem token → 401.
2. `/api/agents` devolve os nove agentes do catálogo neutro, sem as instruções.
3. Conversa criada (201); token de leitura não escreve (403).
4. Mensagem "Revise a segurança do runtime e documente os riscos, sem alterar código." gera plano `rulesVersion` 4 com intenções `security` (revisão) e `documentation`, restrição `no-code-changes`, `developer` excluído, etapa do `security-reviewer` com `permissionPreview.executable: false`.
5. Tarefa no estado `planned` (nada executa); plano consultável; histórico com as duas mensagens.
6. Rota de aprovação inexistente (404/405).
7. SSE em tempo real: `agents.snapshot`, `chat.message`, `task.updated`.
8. Nenhum token nos logs do processo.

**O que este ensaio NÃO prova:** execução por agentes (não existe), retorno de resultados de agentes ao chat (só a resposta determinística do orquestrador), persistência após reinício (armazenamento em memória), comportamento no PUBLICADO (o chat nunca vai ao Pages, H6).

### 1.2 Fluxo funcional alvo × realidade

| Passo do objetivo funcional | DEMO (Pages / sem runtime) | LOCAL (runtime) | PUBLICADO |
|---|---|---|---|
| 1. Solicitação pelo chat | Chat DEMO só local (H6), simulado e rotulado | IMPLEMENTADO (flag desligada por padrão) | Não existe (H6) |
| 2. Orquestrador interpreta | Simulação determinística | IMPLEMENTADO (regras v4, sem modelo) | — |
| 3. Plano criado | Simulado | IMPLEMENTADO | — |
| 4. Tarefas atribuídas aos agentes | Simulado | IMPLEMENTADO (atribuição em plano; sem execução) | — |
| 5. Usuário vê o plano | Sim (rótulo DEMO) | IMPLEMENTADO (cartão do plano, inspetor) | — |
| 6. Agentes no escritório 3D | Sim | IMPLEMENTADO (destaque por plano) | Sim (snapshot público) |
| 7. Estados em tempo real | Simulados | IMPLEMENTADO (SSE) | Snapshot periódico do Publisher |
| 8. Operações sensíveis exigem aprovação | — | **BLOQUEADO** (Approval Service sem rota; 5B) | — |
| 9. Resultados voltam ao chat | — | **BLOQUEADO** (sem execução; 5B) | — |
| 10. Histórico disponível | Sessão do navegador | IMPLEMENTADO **só em memória** (perde no reinício; Bloco 7) | — |

## 2. Pendências de governança (análise e recomendação)

### 2.1 G5 — leitura dos nove agentes (PENDENTE)

Alternativas (detalhe na ADR 0005, seção 5B): (a) manter `**` para todos; (b) matriz por papel (cinco agentes com `**`; `developer`, `documentation-engineer`, `accessibility-ux-reviewer` e `devops-engineer` restritos); (c) escopo por tarefa.

**Recomendação técnica:** decidir **(b) agora como política declarada** e **(c) como alvo** quando o Tool Registry existir. Justificativa: hoje nenhuma leitura de agente passa pelo motor (não há executor), então (b) não reduz risco operacional imediato, mas fixa o contrato que o Tool Registry aplicará desde o primeiro dia; (c) exige A4 e rota de aprovação. **Antes de qualquer provedor externo (Z9), (b) ou (c) é requisito.** Impacto de (b): `devops-engineer` sem código-fonte, `accessibility-ux-reviewer` sem runtime; reversível por catálogo. Mudança afeta `agents.json`, adaptadores, motor e testes (arquivos de governança): exige autorização específica.

### 2.2 Z5 — escrita do `qa-engineer` em `apps/*/test/**` (PENDENTE)

Risco: testes são código executado no CI (`verify-and-build`, com `contents: read`, sem segredos) e localmente pelo desenvolvedor (sem isolamento algum). Um teste malicioso aprovado por engano roda com os privilégios de quem executa `npm test`. P1 retirou do runner de testes a construção do artefato publicado, o que remove o maior impacto no CI, mas **não** protege a máquina local.

**Recomendação:** manter Z5 **negado** até (1) P1 verificado no CI remoto, (2) um segundo revisor humano (CODEOWNERS com efeito) e (3) execução local de testes de agentes só dentro do sandbox (Bloco 6). Quando liberar: `apps/*/test/**` menos os arquivos de governança já listados e menos `helpers.ts`, sem `package.json`/configuração de teste.

### 2.3 L6 — testes graváveis executam código no CI (PENDENTE; não aceito)

Depois de P1 e M3 (locais): o código de teste roda só em `verify-and-build` e `scope-checker-tests`; o artefato vem de `build-pages-artifact` (runner novo, checkout limpo, sem cache, sem testes). Riscos que permanecem: armazenamento de artefatos compartilhado pela execução (plausível), dependências do lockfile executadas no build, `build-pages-artifact` não obrigatório, nada verificado remotamente. **Recomendação:** não aceitar L6 antes de P1 verificado remotamente; considerar o hash do artefato conferido no `deploy` (mitigação parcial) ou workflow separado de publicação (mitigação forte).

### 2.4 R-06 — TOCTOU/hardlink no carregador do catálogo

**Situação:** a parte provada (hardlink lia conteúdo de fora) foi **corrigida** em `a1b12ba` (TESTADO). Permanece uma corrida de três trocas cronometradas (Baixa; provada só por sonda instrumentada; 0 vazamentos em corrida natural). R-06 está **mitigado**, não eliminado.

### 2.5 Corrida residual do catálogo — correção investigada

| Opção | Linux | Windows | Custo / impacto |
|---|---|---|---|
| A. `O_NOFOLLOW` + conferir `readlink(/proc/self/fd/<fd>)` = caminho esperado | **Fecha** a corrida (VERIFICADO em contêiner Linux sem rede: troca de diretório intermediário recusada; link final → `ELOOP`; hardlink continua exigindo `nlink`) | Não disponível (o Node não expõe o caminho de um descritor) | Pequeno; dois caminhos de código por plataforma |
| B. Ler o catálogo dos **objetos Git** do `HEAD` (`git cat-file`, como o Workspace Manager, D9) | Fecha | Fecha | Muda o comportamento: alterações não commitadas no catálogo deixam de valer no runtime (coerente com o verificador de escopo, que usa o commit-base); testes passam a precisar de repositório Git temporário |
| C. Aceitar o risco residual | — | — | Nenhum custo; risco Baixo documentado |

**Recomendação:** B (uniforme, por construção, coerente com D9 e P4); A como alternativa se o comportamento atual (catálogo do disco) for requisito. Altera `apps/runtime/src/catalog.ts` (governança): exige autorização.

### 2.6 CODEOWNERS

Mantido como **proposta informativa** (ADR 0005, seção 5B). Não ativado; proteção da `main` inalterada. Pendência menor: dono para `apps/dashboard/vercel.json`.

## 3. CI e validação remota (preparação de 2026-12-18; primeira execução remota em 2026-12-19)

**Resultado (2026-12-19):** push de `feat/block-5a` e PR #3 em rascunho para a `main` (autorizados; a PR #1 não foi alterada). Run [`50422576393`](https://github.com/felipesilv0607-lab/agentes/actions/runs/50422576393) com **sucesso**: passos 2, 3 e 4 abaixo conferidos (todos os jobs esperados aprovados, envio do artefato pulado, `deploy` ignorado, contagens 168/61/221/284/50/77 com 0 pulados, `npm audit` 0, nenhuma restauração de cache em `build-pages-artifact`). Passos 5 a 7 continuam pendentes (dependem de revisor humano e merge; o passo 6 é feito por este registro e pelo da ADR 0005, seção 5D). O texto abaixo fica como registro da preparação.

**Verificado localmente:** estrutura do workflow (verificação estrutural com controle negativo; parser de subconjunto YAML do revisor independente: grafo de jobs e comandos executados sem perda em relação ao `HEAD` anterior), checkout com `persist-credentials: false` em todos os jobs, `build-pages-artifact` sem `cache:`, sem testes e só depois de `verify-and-build`, `deploy` dependendo dos dois, permissões inalteradas (`contents: read`; `deploy` com `pages: write` e `id-token: write`), Actions fixadas por SHA, checks obrigatórios inalterados (`verify-and-build`, `scope-checker-tests`). Proteção atual consultada por leitura da API (2026-12-18): 1 aprovação, checks `verify-and-build` e `scope-checker-tests`, regras para administradores, Code Owners desligado; aprovação de execução de forks: `first_time_contributors`.

**Procedimento para a validação remota (exige revisor humano e autorização de push):**
1. Push de `feat/block-5a` (ou da branch que for revisada) e PR para a `main`. *(Nota de 2026-12-19: o workflow só dispara em `push` e `pull_request` para a `main` e em `workflow_dispatch`; o push da branch, sozinho, não executa nenhum job. Como a PR #1 contém só os Blocos 1–4, a rota — PR nova de `feat/block-5a` para a `main`, avanço de `feat/runtime-blocks-1-2` (muda a PR #1) ou disparo manual (envia artefato `github-pages` de código não revisado; o deploy continua bloqueado) — é decisão humana pendente.)*
2. Na execução `pull_request`: confirmar os jobs `verify-and-build`, `scope-checker-tests` e `build-pages-artifact` com sucesso; `build-pages-artifact` **sem** passo de envio (pulado); `deploy` ignorado.
3. Conferir nos logs: `verify-and-build` sem `agent-scope-check.test.mjs`; `scope-checker-tests` com 61 testes; `npm audit` com 0 vulnerabilidades (Vite 6.4.6); testes de link simbólico de arquivo **executados** no Ubuntu (não pulados); `governanceCatalog.test.ts` aprovado em Linux; contagens esperadas: scripts 168, runtime 221, orquestrador 284, publisher **50** (desde `0b4a87a`, que acrescentou `canonical.test.ts`; eram 30; corrigido em 2026-12-19, F3), dashboard 77.
4. Em `build-pages-artifact`: nenhum "Restore cache"; `npm ci`, build, CSP e `check-bundle` aprovados.
5. Depois do merge (execução `push` na `main`): `build-pages-artifact` envia `github-pages`; `deploy` encontra o artefato, passa pela verificação de HEAD atual e publica.
6. Registrar números de execução e resultados no README e na ADR 0005 (M3/P1 → VERIFICADOS).
7. Decisão humana separada: tornar `build-pages-artifact` check obrigatório.

## 4. Bloco 5B — plano técnico (só depois do aceite da ADR 0004 e por etapa)

Pré-condições: aceite das ADRs 0005 (G1), 0006 e 0004 (Z1); G5 decidida; Z8 confirmada (v1 só ferramentas de arquivo, Z15); revisor humano. Diretrizes Z13–Z24 respeitadas em cada tarefa.

| # | Tarefa | Depende de | Testes / critério de aceitação |
|---|---|---|---|
| 5B-1 | Publisher recusa `agentes://runtime/execution`; contrato de eventos de execução só com metadados (SR-6, I28) | Z1 | Publisher recusa; eventos sem conteúdo de arquivo/saída; nenhum emissor ativo |
| 5B-2 | Ciclo de vida da execução no contrato: `planned → awaiting-approval → approved → running → collecting → review → done/failed/cancelled`; transições puras e testadas | Z1 | Tabela de transições exaustiva; estados inválidos recusados |
| 5B-3 | Hash de aprovação ampliado: digest da imagem e lista exata de comandos (Z21; lista vazia na v1, Z15); aprovação por tarefa | 5B-2 | Qualquer parâmetro alterado muda o hash; aprovação de outro hash recusada |
| 5B-4 | Tool Registry com lista fechada por papel: `read_file`, `list_files`, `write_file` (Z8); argumentos por esquema estrito; `evaluate` em **toda** chamada (SR-2, SR-13) | 5B-2, G5 | I27 dinâmico; campo desconhecido recusado; ferramenta fora da lista recusada |
| 5B-5 | Módulo único de escrita no workspace (SR-9 a SR-12): confinado a `%LOCALAPPDATA%\agentes\workspaces` (Z24), `wx`/troca atômica, sem links, caixa contra o manifesto, limites de crescimento | 5B-4 | I05–I09 no host; corrida de junction contra o módulo (como I10) sem vazamento |
| 5B-6 | Laço do agente em **processo filho** sem tokens, ambiente mínimo (Z19); sem escrita direta no workspace (requisito Z19/Z24): escreve só via 5B-5 no processo principal | 5B-4, 5B-5 | Ambiente do filho sem tokens (teste); kill do filho no cancelamento |
| 5B-7 | Orçamentos (Z23: 30 passos, 60 chamadas, 5 rodadas, 30 min; tokens com Z9) com falha fechada | 5B-6 | Cada estouro → `failed`, sem changeset |
| 5B-8 | Execution Coordinator: fila de tamanho 1, estados, cancelamento (revoga aprovação, derruba contêiner, apaga workspace), recuperação no reinício (descarta memória, remove órfãos) — **execução desligada** | 5B-2..7 | I18, I19, I20 |
| 5B-9 | Coleta: tar de entrada a partir dos **objetos Git em memória**, nunca do disco; saída só por `collectChangesetFromTar` + validator | 5B-8 | Guarda estática: nenhum `collect*` por disco; ponta a ponta no Docker |
| 5B-10 | Rotas de aprovação atrás de flag desligada (SR-1): token de escrita, `Origin`, identidade da sessão, tela com todos os parâmetros do hash, **código de uso único exibido só no terminal** (Z22) | 5B-3, 5B-8 | Aprovação sem código recusada; código de uso único; replay recusado |
| 5B-11 | Changeset e **patch aplicado manualmente pela pessoa** (Z13, A3); runtime nunca escreve no repositório original; I29 revisado | 5B-9 | `git apply --check` fora do repositório; nenhuma escrita no working tree |
| 5B-12 | Auditoria: eventos de execução com metadados, sem conteúdo (I28); trilha de aprovação | 5B-1, 5B-10 | Varredura de eventos/logs sem conteúdo |
| 5B-13 | Revisão de segurança independente **humana** + aceite (SR-8; portão) | 5B-1..12 | — |
| 5B-14 | S20 etapa 1: revisores somente leitura com ferramentas determinísticas, sem modelo; depois Z9 (modelo local primeiro) | 5B-13 + autorização de execução real | Primeira execução real sob portão |

## 5. Bloco 6 — auditoria do sandbox (estado real)

| Requisito | Estado | Evidência |
|---|---|---|
| Sem rede (só `lo`; DNS/TCP/UDP/`host.docker.internal` bloqueados) | TESTADO | `sandbox.docker.ts` (I01–I04), 13/13 em 2026-12-18 |
| Sem montagem do host; workspace por tar | TESTADO (por construção + teste) | D2; I11–I13 |
| Sem `.git`; sem socket Docker; `/dev` mínimo; uid 10001, sem capacidades, `no-new-privileges`, raiz só leitura | TESTADO | I01–I04, I11–I13 |
| Limites de memória, processos, disco (tmpfs), tempo | TESTADO | I14–I17 |
| Limite de tempo no host (`docker kill` + derrube do cliente) | IMPLEMENTADO; caminho real **não exercitado** | D6 (testado sem Docker com cliente simulado) |
| Cancelamento por estado | **BLOQUEADO** (Execution Coordinator) | I18 parcial |
| Reinício/recuperação | **BLOQUEADO** | I19 |
| Órfãos: remoção na inicialização | TESTADO; durante a execução **BLOQUEADO** | I18 parcial / I20 |
| Coleta só pelo tar; leitor estrito (traversal, links, hardlinks, especiais, bytes após o fim) | TESTADO | `sandboxTar.test.ts`, I05–I08, I10 |
| Integridade da saída (nonce depois da morte dos processos) | TESTADO | regressão Docker do uid compartilhado |
| Validator do changeset (governança, restrito, escopo, caixa, segredo, binário, modo, limites) | TESTADO | I21–I24 |
| Permission Engine em toda ação (dinâmico) | **BLOQUEADO** (sem executor) | I27 parcial (estático) |
| Nenhum conteúdo em eventos/logs de execução | **BLOQUEADO** (eventos de execução não existem) | I28 parcial |
| Aplicação (patch manual) | **BLOQUEADO** | I29 |
| Imagem mínima própria sem ferramentas de rede | **PENDENTE** (diretriz Z15; download/build não autorizados) | ADR 0006, seção 5 |

**O Bloco 6 não está concluído.** Nenhuma correção nova do sandbox está autorizada nesta etapa.

## 6. Bloco 7 — persistência e produção (planejamento de 2026-12-18; persistência local implementada em 2026-12-23, ver seção 0 e ADR 0007)

Princípio: manter as interfaces atuais (o Event Store já declara a interface que uma implementação persistente deve cumprir) e trocar só a implementação, atrás de configuração.

| Tema | Proposta | Decisão humana |
|---|---|---|
| Event Store persistente | Implementação da mesma interface sobre armazenamento durável, append-only, com sequência única e verificação de integridade (hash encadeado por evento) | Motor: **SQLite local** (sem serviço externo; adequado a uso local monousuário) ou **PostgreSQL** (multiusuário/servidor). Recomendação: SQLite primeiro; PostgreSQL só com requisito de servidor. Qualquer uma adiciona a primeira dependência de produção do runtime |
| Conversas, planos, tarefas | Mesma persistência, Unit of Work em transação | Junto com o motor |
| Recuperação após reinício | Reidratar estado do Event Store; execuções em andamento → `failed` (SR-5) | — |
| Migrações | Versão de esquema no banco; migrações só para frente, testadas | — |
| Backup e restauração | Backup do arquivo/banco com verificação de integridade; teste de restauração | Local e frequência |
| Logs e monitoramento | Logs estruturados sem conteúdo nem segredos (já é regra); métricas locais (`/api/status`) | Destino externo, se houver |
| Segredos | Tokens e chaves só por ambiente/cofre do SO; nunca em arquivo do repositório; rotação | Cofre |
| Configuração de produção | Perfil explícito; flags de chat/execução desligadas por padrão; loopback por padrão | Exposição em rede (hoje não suportada) |
| Segurança da API e rate limiting | Já: tokens separados, `timingSafeEqual`, limites de corpo, rate limiter de chat. Produção exposta exigiria TLS, autenticação de usuário real e revisão de Host/Origin | Exposição em rede |
| Deploy e rollback | Dashboard: Pages com HEAD atual da `main` (já). Runtime: distribuição local versionada; rollback = versão anterior + esquema compatível | Modelo de distribuição |

Nenhuma infraestrutura externa, serviço pago ou deploy será criado sem autorização.

## 7. Decisões humanas pendentes (consolidadas, com recomendação)

| # | Decisão | Recomendação técnica | Impacto |
|---|---|---|---|
| 1 | Revisor humano para a PR #1 (Blocos 1–4, `feat/runtime-blocks-1-2`) e para a futura PR de `feat/block-5a` (5A, governança, sandbox desativado e correções de segurança; ainda sem PR). *(Atualizado em 2026-12-21: essa PR existe — PR #3, rascunho, `REVIEW_REQUIRED`, sem revisão; o repositório continua com um único colaborador.)* | Convidar um segundo revisor com acesso de escrita | Sem isso nada integra na `main` (Política A) |
| 2 | Push para validar M3/P1 no CI remoto | Autorizar depois do item 1, seguindo a seção 3 | Única forma de verificar P1/M3. **Concluído em 2026-12-19** por autorização expressa (antes do item 1): run `50422576393` verde no evento `pull_request` (PR #3, rascunho) |
| 3 | `build-pages-artifact` como check obrigatório | Sim, depois da primeira execução remota verde | Evita `main` quebrada no build limpo. A condição técnica foi cumprida em 2026-12-19 (run `50422576393`); a mudança na proteção da `main` continua decisão humana pendente |
| 4 | G5 (leitura) | (b) como política agora; (c) como alvo | Seção 2.1 |
| 5 | Z5 (escrita do qa) | Manter negado até P1 remoto + 2º revisor + sandbox para testes | Seção 2.2 |
| 6 | L6 | Não aceitar antes de P1 remoto | Seção 2.3 |
| 7 | Corrida residual do catálogo | Opção B (objetos Git) | Seção 2.5; altera governança |
| 8 | Hash do artefato no `deploy` / workflow separado | Hash agora; separação se L6 exigir | Altera `.github/**` (restrito) |
| 9 | Teste estrutural do workflow em `scripts/governance.test.mjs` | Sim | Pequeno; arquivo de governança |
| 10 | Dono de `apps/dashboard/vercel.json` no CODEOWNERS (proposta) | Sim (configuração de deploy) | Só documental até haver 2º revisor |
| 11 | Aceite das ADRs 0005 (G1), 0006 e 0004 (Z1) | Revisão humana na ordem 0005 → 0006 → 0004 | Pré-condição do 5B |
| 12 | Imagem mínima própria (Z15) | Autorizar a criação antes de liberar comandos | Pré-condição de comandos |
| 13 | Motor de persistência (Bloco 7) | SQLite local primeiro | Primeira dependência de produção |
| 14 | **Publisher: snapshot com chave duplicada e escapes `\u` (RV-B-L1, PROVADO)** | **Autorizar primeiro**: publicar só o DTO reserializado; arquivo de governança (`apps/publisher/**`). **Decidido e concluído em 2026-12-19:** autorizado expressamente; corrigido em `0b4a87a` (só o DTO validado, reserializado na forma canônica, é gravado; JSON não canônico é recusado) e documentado em `0e4f1bb` (`matriz-requisitos.md`, `public-snapshots.md`). Validação local: Publisher 50/50, réplica 23/23, Docker 13/13; revisão por IA (não humana) sem crítico/alto/médio. Residual Baixo: `storeSnapshot` depende dos chamadores para a varredura | Único achado com efeito no fluxo atual. **Resolvido** (CI remoto ainda não executado). *(Atualizado em 2026-12-21: verificado no CI remoto em `pull_request` — run `50422576393`, Publisher 50/50.)* |
| 15 | Tar de entrada sem disco (RV-B-M1) e aprovação ligada à execução (RV-B-M2) | Incorporar como requisitos de 5B-3/5B-9 (já previstos) e corrigir antes de qualquer chamador | Latentes |
| 16 | Endurecimentos de baixa severidade (RV-B-L2, L3; RV-A-L1–L4, L6, I3) | Pacote único de governança, por etapa | Pequenos; arquivos de governança |
| 17 | Testes de regressão de código protegido graváveis (RV-B-L4/RV-A-L5) | Pôr na governança | Reduz escrita de coordinator/developer/qa |

**Atualização de 2026-12-21 (itens 15 e 16; detalhe em `matriz-requisitos.md`, nota de 2026-12-21):** RV-B-M1 corrigido (`f0ed0f2`); RV-B-M2 itens c e d corrigidos (`db1109a`), itens a e b **abertos** (dependem de Z1, tarefa 5B-3); RV-A-L2, L3, L4 e L6 corrigidos (`75af449`, `2594d7a`, `9a3cfb6`); RV-B-L2 e RV-B-L3 abertos (exigem o motor Docker para teste); RV-A-L1 e item 17 continuam decisão humana. F5 corrigido (`a321083`). F7 (`package-manager-cache: false` explícito em `build-pages-artifact`) **proposto, não aplicado** (altera `.github/**`). Tudo local, sem push; CI remoto não executado sobre esses commits.

## 8. Revisão independente de 2026-12-18

Nenhum achado crítico ou alto; 2 médios latentes, 1 baixo provado com efeito atual (Publisher), demais baixos/informativos. Detalhe na seção "Revisão independente" de [`matriz-requisitos.md`](matriz-requisitos.md). Revisão por subagentes isolados e somente leitura; **não equivale a revisão humana**.
