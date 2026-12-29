# ADR 0006 — Sandbox de execução com Docker, transporte por tar e fundações da 5B (Approval Service, Workspace Manager, changeset)

**Status:** **proposta (2026-12-17)**, não aceita. O aceite e qualquer liberação de execução real são decisões humanas. Nenhum código de produção chama o Sandbox Runner, o Approval Service ou o Workspace Manager; `isolationEnabled` continua `false`; não há rota HTTP nova.
**Relacionado:** ADR 0004 (**aceita** em 2026-12-23, revisão 2, com a S20 atrás de portão próprio; `docs/architecture/adr-0004-bloco-5b-execucao-controlada.md`; S1–S20, seção 6, I01–I30), ADR 0005 (P3/P4, R-02/R-03), ADR 0001 (Arquitetura B).
**Natureza:** redigida pelo mesmo modelo que implementou o código. Não é revisão independente e não substitui decisão humana.

Legenda: **IMPLEMENTADO** (código existe), **TESTADO** (teste automatizado executado com evidência), **PENDENTE**, **HIPÓTESE**.

## 1. Contexto

A ADR 0004 propõe execução de agentes em contêiner descartável, sem rede, com workspace exportado dos objetos Git, coleta do changeset fora do contêiner e aplicação só por ação humana. O mandato de 2026-12-17 pediu escolher o motor de sandbox **por testes reais** e avaliar `--disallow-code-generation-from-strings` e `--permission`.

Ambiente real: Windows 11 Pro, usuário sem privilégio de administrador; Docker Desktop (cliente e motor 29.9.2) sobre WSL 2 (kernel 6.18 `microsoft-standard-WSL2`, cgroup v2, seccomp padrão); Hyper-V, WSL e VMP habilitados. Podman e VM dedicada não estão instalados.

## 2. Decisões

| ID | Decisão | Motivo / evidência | Estado |
|---|---|---|---|
| D1 | **Motor: Docker Desktop (WSL 2)** | Único motor disponível; passou nas sondas e na suíte `test:sandbox` (seção 4). Podman e VM dedicada **não foram testados** (não instalados) | IMPLEMENTADO, TESTADO |
| D2 | **Sem montagem do host**: workspace entra por tar no stdin e volta por tar no stdout | Ensaio: com montagem, links/hardlinks/FIFOs criados pelo agente existiriam no host. Por tar, chegam só como entradas tipadas e são recusados pelo leitor estrito | IMPLEMENTADO, TESTADO |
| D3 | `/workspace` e `/tmp` em **tmpfs com tamanho fixo** | Volume nomeado não tem limite de tamanho no Docker Desktop; volume tmpfs não persiste entre contêineres. O tmpfs do contêiner é contabilizado na memória (limite de disco efetivo) | IMPLEMENTADO, TESTADO |
| D4 | Perfil: `--pull never`, cliente Docker com `--context default` (um `currentContext` do usuário não redireciona para outro motor), `--network none`, `--read-only`, `--cap-drop ALL`, `no-new-privileges`, usuário 10001, `--pids-limit`, `--memory` = `--memory-swap`, `--cpus`, `nofile`/`core` limitados, `--ipc none`, `--log-driver none`, ambiente limpo, `--entrypoint sh` com wrapper fixo | ADR 0004, 6.2 | IMPLEMENTADO, TESTADO |
| D5 | Wrapper como PID 1: extrai, roda o agente com `timeout -s KILL`, descarta stdout/stderr do agente, `kill -9 -1`, espera todo outro processo virar zumbi (até ~5 s; senão `exit 72`, falha fechada), lê um nonce do kernel (`/proc/sys/kernel/random/uuid`, builtin, sem processo novo) e devolve `AGENTES-BEGIN <nonce>` + tar + `AGENTES-END <nonce> <código>` | O agente tem o mesmo uid do PID 1 e alcança os pipes reais por `/proc/1/fd/*` enquanto roda (**provado**: falsificava o código de saída e injetava bytes no tar, seção 7). Com o nonce gerado depois da morte do agente, qualquer prefixo injetado invalida a saída; o código do agente vem só do trailer; stderr não é lido. Saída do agente nunca vai a log (S16) | IMPLEMENTADO, TESTADO (unidade + Docker) |
| D6 | Limite rígido de tempo no host (`docker kill` assíncrono após tempo + 30 s; se o cliente não terminar em 15 s, o processo local é derrubado e o resultado é `engine-failed`), teto de bytes da saída, `OOMKilled` → `memory-limit`, contêiner sempre removido | Falha fechada (S17). Nenhuma chamada síncrona: todas as chamadas ao cliente Docker (`image inspect`, `create`, `start`, `inspect`, `kill`, `rm`, `ps`) passam por `runProcess`, assíncrono e com tempo-limite (o processo é derrubado e o resultado é falha fechada); `sandboxAvailable` e `removeOrphanSandboxes` passaram a ser assíncronas (autorização de 2026-12-17). O cliente é resolvido por caminho ABSOLUTO, só em diretórios absolutos do PATH (nunca no diretório atual; no Windows só `docker.exe`). `runProcess` não pode ser importado por outro módulo do runtime (teste). `removeOrphanSandboxes` conta só remoções confirmadas e deve rodar apenas na inicialização. Testado sem Docker (`runProcess` com o próprio `node`: tempo-limite, event loop livre, teto de saída, binário inexistente) e com Docker (13/13). Limite conhecido: derrubar o cliente não cancela a operação no motor; contêineres rotulados que sobrarem são removidos por `removeOrphanSandboxes` | IMPLEMENTADO. TESTADOS: teto de saída, memória, remoção. **Não exercitados:** o caminho do `docker kill` no host e o derrube do cliente (o `timeout` interno sempre age antes; simular motor travado exige injeção de falha) |
| D7 | Imagem **fixada por digest** e já presente localmente; o runner nunca faz pull (`--pull never` no `create`, além da verificação prévia) | Testada: `node@sha256:deb5d667…eba6f` (node:24-alpine, Node 24.24.0, BusyBox 1.38.0), sem binários setuid/setgid | IMPLEMENTADO, TESTADO |
| D8 | **Trava `enabled`**: `runInSandbox` recusa sem `enabled: true`; nenhum chamador de produção | Execução real só com liberação humana | IMPLEMENTADO, TESTADO |
| D9 | Workspace a partir da **árvore Git do commit-base** (`ls-tree -r -z` + `cat-file --batch`, ambiente Git neutro): nada não rastreado, ignorado ou local entra; links (`120000`) e submódulos (`160000`) excluídos; colisão de caixa recusa o workspace; cada caminho passa pela decisão de leitura do Permission Engine | ADR 0005, P3/P4; R-02/R-03 | IMPLEMENTADO, TESTADO |
| D10 | **Changeset** comparado ao manifesto (SHA-256), validado caminho a caminho pela decisão de escrita do Permission Engine, mais recusa de binário, segredo conhecido, modo executável alterado, links, especiais e limites; qualquer violação invalida tudo | ADR 0004, S10/S12 | IMPLEMENTADO, TESTADO |
| D11 | **Approval Service**: aprovação humana, uso único (tentativa inválida também consome), validade de 15 min, hash canônico de todos os parâmetros (tarefa, plano, agente, commit, ferramentas, rede, limites, concessões restritas); agente, orquestrador ou runtime nunca aprovam | ADR 0004, S1/S2 | IMPLEMENTADO, TESTADO (unidade); sem rota |
| D12 | `--disallow-code-generation-from-strings` no `npm start` do runtime | Compatível: suíte do runtime 201/201 com a flag; inicialização real verificada (401 sem token, 200 com token) | IMPLEMENTADO, TESTADO |
| D13 | `--permission` do Node **não adotado** | Compatível em parte (198/201; falha só em criação de links nos testes), mas o runtime precisa de `--allow-child-process` (git, docker), e processos filhos não herdam restrição; a própria documentação do Node não o trata como sandbox contra código malicioso. Eficácia baixa para o risco real; a barreira é o contêiner | Avaliado; não adotado |

## 3. Arquivos

- `apps/runtime/src/sandbox/dockerRunner.ts`, `apps/runtime/src/sandbox/tar.ts`
- `apps/runtime/src/workspace/gitTree.ts`, `workspaceManager.ts`, `changeset.ts`
- `apps/runtime/src/approval/approvalService.ts`
- Testes: `apps/runtime/test/{sandboxTar,sandboxRunner,workspace,approval}.test.ts` (suíte padrão) e `apps/runtime/test/sandbox.docker.ts` (`npm run test:sandbox`, explícita, exige Docker; sem Docker os testes **falham**, não são pulados); `apps/runtime/test/sandbox.toctou.ts` (`node --test test/sandbox.toctou.ts`, explícita, corrida de ~10 s, não usa Docker); auxiliar só de teste `apps/runtime/test/sandboxHostCollector.ts` (coleta no host, V-I10); `apps/runtime/test/governanceCatalog.test.ts` (leitura restrita do catálogo, V-I10, seção 8).
- Todos são governança (`apps/runtime/src/{approval,sandbox,workspace}/**`); as capacidades de E/S novas foram liberadas uma a uma na guarda estática `ioBoundary.test.ts` (complementar, não é barreira).

## 4. Testes I01–I30 (ADR 0004, seção 12)

| ID | Situação | Evidência |
|---|---|---|
| I01–I04 rede, socket, dispositivos, privilégios | **TESTADO** | `sandbox.docker.ts`: só `lo`; DNS, TCP, UDP e `host.docker.internal` bloqueados; sem `docker.sock`; `/dev` mínimo (sem `shm`); uid 10001, `CapEff` 0, `NoNewPrivs` 1, seccomp 2, raiz somente leitura, nenhum setuid |
| I05–I08 links, hardlinks, junctions, especiais | **TESTADO** | Contêiner: symlink, hardlink, FIFO e link de diretório chegam como violação no tar. Host: junction e hardlink no workspace recusados pelo coletor **auxiliar de teste** (`sandboxHostCollector.ts`; a produção não percorre o disco, V-I10); remoção não segue junction (`workspace.test.ts`) |
| I09 nomes reservados do Windows | **TESTADO** | `sandboxTar.test.ts`, `unsafePathReason` |
| I10 TOCTOU | **TESTADO** (corrida real; suíte opcional `sandbox.toctou.ts`) — **V-I10 encontrada e CORRIGIDA** | Contêiner: por construção (nada do agente se materializa no host; tar após `kill -9 -1`, enquadramento por nonce, leitor estrito). **Host:** a antiga coleta por percurso do disco (`collectChangeset`) aceitava conteúdo de fora quando um diretório intermediário era trocado por junction durante a coleta (≈0,1% das coletas, sem violação). **Correção (opção A, 2026-12-17):** a coleta no host saiu de `src` e virou auxiliar de teste (`test/sandboxHostCollector.ts`); a produção coleta só pelo tar. A garantia é **por construção**: o caminho de produção recebe bytes já lidos pelo leitor estrito e não lê o disco; guardas estáticas impedem a volta (`changeset.ts` e `tar.ts` sem `fs`, `src` sem importar `test/`, nenhuma exportação `collect*` além de `collectChangesetFromTar`). A suíte **exige** que a corrida continue reproduzindo o vazamento contra o auxiliar de teste. **Risco residual (Baixa):** a guarda por nome não impede recriar um percurso com outro nome em módulo que já pode ler o disco; o único módulo de `src` que lê **conteúdo** de arquivo do disco, `catalog.ts`, foi **restringido em 2026-12-18** (o `workspaceManager.ts` só usa `lstat`/`readdir`/`realpath` e lê conteúdo pelos objetos Git) (seção 8); a revisão humana continua necessária |
| I11–I13 `.git`, repositório, host, variáveis | **TESTADO** | Sem `.git`, sem montagem do host, ambiente = variáveis da imagem + `HOME` + `OLDPWD`/`PWD`/`SHLVL` do shell |
| I14–I17 memória, processos, disco, tempo | **TESTADO** | `memory-limit`; bomba de processos com recusas; `dd` além do tmpfs falha; `timeout` em 3 s |
| I18–I20 cancelamento, reinício, órfãos | **Parcial** | Remoção de órfãos por rótulo **TESTADA**; cancelamento por estado e reinício **PENDENTES** (dependem do Execution Coordinator, não implementado) |
| I21–I24 validator | **TESTADO** | Governança, restrito, fora do escopo, caixa (inclusive em prefixos de diretório), somente leitura, caminho de segredo, segredos no conteúdo (heurística), binário, modo executável, tamanho, limites, caminho excluído do workspace e conflito arquivo/diretório (`workspace.test.ts`), e ponta a ponta no Docker |
| I25–I26 aprovação | **TESTADO** (unidade) | `approval.test.ts` (inclui identidades com caixa diferente e requisição com getter). O aprovador é **autodeclarado**: autenticação depende da rota (PENDENTE) |
| I27 Permission Engine em toda ação | **Parcial** | Estático: guarda `ioBoundary`. Dinâmico **PENDENTE** (sem executor) |
| I28 nenhum conteúdo em eventos/logs | **Parcial** | Saída do agente descartada; `--log-driver none`. Eventos de execução **PENDENTES** |
| I29 aplicação em branch nova | **PENDENTE** | Não implementado |
| I30 regressão completa | Executada nesta etapa | Ver relatório da etapa |

## 5. Limitações e riscos

- **O limite real é a VM do Docker Desktop**, que compartilha um kernel com todos os contêineres. Fuga de contêiner não é eliminável (ADR 0004, seção 17).
- A imagem `node:24-alpine` contém `wget` e `nc` (applets do BusyBox). Sem rede, eles não alcançam nada, mas a ADR 0004 pede imagem sem ferramentas de rede. **Diretriz aprovada (2026-12-17):** imagem mínima própria com BusyBox (o wrapper precisa de `sh`, `timeout` e `tar`), sem ferramentas de rede, fixada por digest e com dependências controladas, **requisito antes de liberar comandos**. Download, build e criação da imagem **não autorizados** agora.
- Disco limitado só pelo tmpfs, ou seja, pela memória do contêiner. Isso é adequado para o primeiro uso; workspaces maiores exigem outra estratégia.
- **HIPÓTESE:** comportamento idêntico em Docker Engine nativo no Linux ou no CI. **Política aprovada (2026-12-17):** `test:sandbox` roda só localmente, com **evidência obrigatória** (comando, versão do Docker, digest da imagem, resultado) a cada mudança no Docker, na imagem ou no runner. Os testes sem Docker do runner, do tar e da guarda D6 rodam no CI (`npm test`).
- **HIPÓTESE:** atualizações do Docker Desktop podem mudar o perfil padrão (seccomp, `/dev`). A suíte deve ser executada de novo a cada atualização.
- A busca de segredos no conteúdo é **heurística** (7 padrões); codificação ou concatenação passam. A contenção real é o workspace sem segredos e sem rede.
- O agente e o wrapper compartilham o uid 10001. O enquadramento por nonce fecha a falsificação provada, mas o agente ainda pode estragar a própria saída (resultado `invalid-output`, falha fechada). Separar os uids exigiria `CAP_SETUID`/`CAP_SETGID`/`CAP_KILL` no wrapper; não adotado (alternativa registrada).
- **V-I10 (Baixa, latente; CORRIGIDA em 2026-12-17, opção A):** a coleta do workspace por percurso do disco do host aceitava conteúdo de fora quando outro processo trocava um diretório intermediário por junction. Ela foi retirada do código de produção (só existe como auxiliar de teste) e a produção coleta exclusivamente pelo tar validado. A reprodução da corrida é mantida contra o auxiliar de teste. **Requisitos aprovados para a ADR 0004 (2026-12-17):** o laço do agente (Z19) não tem permissão de escrita no workspace; o diretório de workspaces (Z24) é acessível só ao usuário do runtime. **Atenção futura:** se o Execution Coordinator montar o tar de entrada lendo o workspace do disco, a mesma classe de corrida volta; o tar de entrada deve vir dos objetos Git em memória.
- **Risco residual aceito formalmente (decisão humana de 2026-12-17, Z14):** wrapper e agente compartilham o uid 10001 na v1. Mitigação: enquadramento por nonce lido do kernel depois da morte de todos os outros processos, leitor de tar estrito, código do agente só pelo trailer. Efeito residual: o agente só consegue estragar a própria saída (`invalid-output`, falha fechada). **Reavaliar** se surgir qualquer canal novo de saída do contêiner (Z18) ou se o modelo de saída mudar.
- **`catalog.ts` (V-I10, 2026-12-18):** antes, aceitava instrução por **hardlink** para arquivo de fora (**provado**: o conteúdo externo entrava nas instruções) e tinha um leitor genérico de caminho com janela entre a conferência e a leitura. Corrigido (seção 8). Resta, como **HIPÓTESE de risco Baixo**, uma corrida que exigiria três trocas cronometradas entre chamadas de sistema consecutivas, feita por processo local com escrita em qualquer diretório do caminho (a raiz do repositório, `packages/`, `packages/agent-catalog/` ou um ancestral), durante a inicialização. **Provada por sonda instrumentada** na revisão independente de 2026-12-18 (trocas disparadas em pontos exatos); em corrida natural, 0 vazamentos em 422 carregamentos. No Linux, abrir com `O_NOFOLLOW` e comparar `/proc/self/fd/<fd>` com o caminho esperado fecharia a corrida; no Windows o Node não expõe o caminho do descritor (alternativa registrada, não implementada).
- Ainda não implementados: Tool Registry e lista fechada de ferramentas por papel, Execution Coordinator (fila, estados, cancelamento, recuperação, eventos), concessão por tarefa para caminhos restritos, aplicação em branch nova e rotas HTTP. **Sem esses componentes não há execução real**, e ela não deve ser liberada.

## 6. Decisões humanas pendentes

1. Aceitar esta ADR (e a ADR 0004).
2. Imagem mínima própria em vez de `node:24-alpine`: **diretriz aprovada em 2026-12-17** (BusyBox, sem rede); criação **não autorizada** ainda.
3. Liberação gradual (ADR 0004, S20) depois do Execution Coordinator, do Tool Registry, de I18–I20, I27–I29 e de revisão de segurança independente humana.

## 7. Revisão adversarial de 2026-12-17 (rodada 2; subagentes isolados somente leitura, mais provas no motor real; não equivale a revisão humana)

| Achado | Severidade | Evidência | Tratamento |
|---|---|---|---|
| Agente falsifica o código de saída (`AGENTES-EXIT 0` escrito em `/proc/1/fd/12`, o stderr real guardado pelo `ash`) | Média | **Provado** no Docker: agente com `exit 5` resultava em `completed`, inclusive com 6 kB de preenchimento | Enquadramento por nonce (D5); stderr ignorado; teste de regressão Docker para os fd 1, 2, 11 e 12 |
| Agente injeta bytes no fluxo tar (`/proc/1/fd/11`) | Média | **Provado** (`invalid-output` com lixo; um tar bem formado substituiria a saída) | Idem; prefixo injetado → `invalid-output` (teste Docker) |
| Host trava se `docker kill` falhar; `spawnSync` dentro de handler bloqueia o event loop por até 30 s | Alta | Leitura do código | `kill` assíncrono + derrube do cliente em 15 s → `engine-failed` (D6). **Testado em 2026-12-17** sem Docker (cliente simulado que ignora SIGKILL e `docker kill` travado; relógio simulado; caminho feliz sem guarda); 5 mutações detectadas |
| `create` podia fazer pull se a imagem sumisse entre `inspect` e `create` | Média | Leitura do código | `--pull never` (teste de unidade) |
| Contexto do cliente Docker do usuário podia apontar outro motor | Baixa | Leitura do código | `--context default` em todas as chamadas |
| Changeset aceitava como `added` caminho excluído do workspace (link, submódulo, leitura negada) ou abaixo dele | Média | Leitura do código | Violação `excluded-path` (teste) |
| Conflito arquivo/diretório e caixa diferente em prefixo de diretório | Baixa | Leitura do código | `file-directory-conflict`, `case-mismatch` (teste) |
| Escrita em caminho de segredo (`readDeny`) aceita | Baixa | Leitura do código | Violação `secret-path` no validator (teste). O motor de permissões não foi alterado |
| Aprovador com caixa diferente (`Developer`) e requisição lida duas vezes (getter) | Baixa | Leitura do código | Comparação sem caixa; cópia única por JSON (testes). Autenticação continua PENDENTE |
| Afirmações sem teste (D5, D6, D7, I10) | Média | Revisão | Teste Docker de processos em segundo plano (fumaça); D6 marcado como não exercitado; I10 e D7 reescritos |
| Mutações das correções | — | 5 mutantes (enquadramento, árvore do changeset, caminho de segredo, cópia única, caixa) | 5/5 detectados |

### Re-revisão das correções (2026-12-17, subagente isolado somente leitura)

Correções principais confirmadas (nonce imprevisível, regex e janelas, promessa sem resolução dupla, ordem de status em falha fechada, `--pull never`, `--context default`, cópia única na aprovação, adições de governança). Novos achados:

| Achado | Severidade | Tratamento |
|---|---|---|
| `readTar` ignorava bytes depois do primeiro bloco zerado (um tar forjado no miolo esconderia o real) | Média | Qualquer byte não zero depois do fim → `TarError` (teste) |
| Corrida: escrita do agente já dentro do kernel quando o SIGKILL chega poderia cair depois de `AGENTES-BEGIN` | Média (plausível) | Wrapper espera todo outro processo virar zumbi antes do nonce (D5); junto com o item anterior, a corrida fica sem efeito. Testado no Docker (suíte 13/13) |
| D6 dizia "nunca bloqueia o event loop", mas há chamadas síncronas | Média | Texto corrigido; tornar assíncrono fica **PENDENTE** (sem chamador hoje) |
| Dois arquivos novos que só diferem em caixa | Baixa | `case-mismatch` (teste) |
| Falso positivo em repositório com grafias de diretório mistas no commit-base | Baixa | Todas as grafias do commit-base aceitas; só grafia nova é recusada (teste) |
| Dobra de caixa Unicode (`ı`, `İ`, `ſ`) | Média (plausível) | **Refutado nesta máquina** (NTFS criou arquivos distintos de `git.txt`/`permissions.txt`); não testado em outros volumes ou versões do Windows |
| `**/.lfsconfig`, `**/.husky/**` fora da governança | Baixa | **Aplicado em 2026-12-17** (ADR 0005, G8, com 16 casos de regressão nos dois casadores) |
| Mutações | — | 4/4 detectadas |

## 8. Consolidação de 2026-12-18 (mandato de conclusão da fase de segurança e governança)

A ADR **continua proposta**; nada aqui é aceite. Evidências locais (Windows 11, Node 24.15.0, Docker Desktop 29.9.2); nada foi executado no CI remoto.

| Item | Situação | Evidência |
|---|---|---|
| V-I10 em `catalog.ts` (R-06 da ADR 0001) | **IMPLEMENTADO e TESTADO** | Leitura restrita a `packages/agent-catalog/agents.json` e `instructions/<id>.md` (nome no formato de id), abaixo do caminho real da raiz; sem leitor genérico de caminho; nenhum componente pode ser link ou junction (`lstat` em cada componente + `realpath` nativo); arquivo regular com **um único vínculo** (hardlink recusado); leitura pelo descritor, que precisa ser o mesmo arquivo (volume + inode) visto antes da abertura, com nova conferência de links e identidade depois da leitura; limites de 1 MiB por arquivo e 64 instruções. Os nove agentes carregam iguais (mesmos ids e textos). Testes: `apps/runtime/test/governanceCatalog.test.ts` (governança; 8 aprovados e 1 pulado no Windows: link simbólico de arquivo exige privilégio). Sonda antes × depois: hardlink **vazava** → recusado; junctions já eram recusadas e continuam; corrida contra o diretório `instructions` (≈0,9 mil carregamentos, ≈0,7 mil trocas): 0 vazamentos nas duas versões |
| Mutações da validação do catálogo | 7/8 detectadas | Detectadas: sem `nlink`, sem formato de nome, sem links/`realpath`, só sem `isSymbolicLink`, sem limite de quantidade, sem limite de tamanho, componente não diretório. **Sobrevive:** retirar a conferência de identidade antes/depois, que só age numa corrida e não tem teste determinístico (limitação registrada) |
| Reexecução de I10 (suíte opcional `sandbox.toctou.ts`) | **TESTADO** | 2/2: a corrida continua reproduzindo o vazamento contra o auxiliar de teste (8 vazamentos em 5.420 coletas, 797 trocas, controle positivo verdadeiro) e o caminho de produção continua sem ler o disco |
| Guarda estática de E/S (`ioBoundary.test.ts`) | **TESTADO** | Lista de símbolos do `catalog.ts` atualizada (sai `readFileSync`; entram `openSync`, `fstatSync`, `readSync`, `closeSync` e o tipo `BigIntStats`); global `BigInt` não foi liberado (literais `bigint`). A guarda continua detector, não barreira |
| Coleta exclusiva por tar | **VERIFICADO** | Só `collectChangesetFromTar` em `src`; `changeset.ts` e `tar.ts` sem `node:fs`; coletor de host só em `test/` (testes estruturais de `sandbox.toctou.ts` e `workspace.test.ts`) |
| Leitor de tar estrito | **TESTADO** (sem mudança) | `sandboxTar.test.ts` na suíte padrão; bytes depois do fim recusados |
| Proteções do workspace | **TESTADO** (sem mudança) | `workspace.test.ts`: árvore Git do commit-base, links e submódulos excluídos, remoção não segue junction; requisitos Z19/Z24 registrados na ADR 0004 (sem implementação) |
| UID compartilhado (Z14) | **Risco aceito** (decisão humana de 2026-12-17), sem mudança | Regressão Docker do nonce aprovada (13/13). Reavaliar se surgir canal novo de saída |
| D6 e I10 | D6 **TESTADO** sem Docker (suíte padrão); caminho do `docker kill` real continua **não exercitado**. I10 como acima | — |
| Suíte Docker local (`npm run test:sandbox`) | **TESTADO** | 13/13 em 2026-12-18T22:48:59Z; Docker 29.9.2 (`--context default`); imagem `node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f`, presente localmente, sem pull |
| Política de `test:sandbox` | **DOCUMENTADO** | Só local, com evidência obrigatória (comando, versão do Docker, digest, resultado, data) a cada mudança no Docker Desktop, na imagem, no runner, no tar, no changeset, no Workspace Manager ou em módulo que eles importem (o `catalog.ts` alimenta o Permission Engine da suíte). Não roda no CI (HIPÓTESE de comportamento diferente em Docker nativo) |
| Imagem e dependências | **PENDENTE** (diretriz aprovada) | Continua `node:24-alpine` fixada por digest, com `wget`/`nc` do BusyBox (sem rede). Imagem mínima própria é **requisito antes de liberar comandos** (Z15); download, build e criação continuam não autorizados. Runtime sem dependências de produção; `npm audit` na regressão |

**Bloqueios de liberação (execução real continua proibida até todos estarem implementados e testados):** I18 (cancelamento por estado; só a remoção de órfãos está testada), I19 (reinício/recuperação), I20 (órfãos durante a execução, além da inicialização), I27 (Permission Engine em toda ação, dinâmico), I28 (nenhum conteúdo em eventos e logs de execução), I29 (aplicação em branch nova), mais Tool Registry, Execution Coordinator, concessão por tarefa, autenticação do aprovador, imagem própria e revisão de segurança independente **humana**.
