# ADR 0004 — Bloco 5B: execução controlada, isolamento e changesets (proposta)

**Status:** **ACEITA (Z1) em 2026-12-23** pelo responsável (Felipe), **revisão 2**, **com a S20 atrás de portão próprio** (não aprovada). Registro, escopo e limites do aceite: **seção R11**. O texto aceito é o blob `ab4946dcea7faad232c10bfeb1b62449f0c0190e` (commit `2247952` da branch `docs/adr-0004-rev2`); depois do aceite, só esta linha mudou e a seção R11 foi acrescentada. Status anterior, preservado: *"proposta, revisão 2 (2026-12-17). Não aceita. O aceite (Z1) é decisão humana; até lá, Tool Registry e Execution Coordinator não são implementados, e a execução real continua desativada (`isolationEnabled: false`, trava `enabled` do Sandbox Runner, nenhuma rota de aprovação ou execução)."*
**Revisão 1:** 2026-12-14, commit `4261e32` na branch local `docs/adr-0004-execucao-5b` (nunca enviada). O texto integral da revisão 1 está preservado no **Anexo A** deste arquivo, dentro de um bloco cercado (blob `fb2cedf2a61454941dc4d57a8d26257230c53801`). Os identificadores S, Z e I do Anexo A são os da revisão 1; onde divergirem, valem as seções R1–R8.
**Relacionado:** ADR 0001, ADR 0003 (seção 12.4), ADR 0005 (governança; proposta), ADR 0006 (sandbox Docker, Approval Service, Workspace Manager, changeset; proposta), `docs/event-contract.md`, `standards/AI-AGENT-POLICY.md`, `standards/SECURITY-BASELINE.md`.
**Decisões humanas de 2026-12-17:** Z13, Z14, Z15, Z18, Z19, Z21, Z22, Z23, Z24 aprovadas **como diretrizes arquiteturais**; Z20 aprovada como princípio; Z16 decidida (manter a branch). Ver **R9**. Aprovar uma diretriz **não** é aceite da ADR e **não** autoriza implementação.
**Natureza:** revisão redigida pelo mesmo modelo que implementou o código citado. Não é revisão independente e não substitui aceite humano. A revisão independente desta revisão 2 está na seção R8.

Legenda: **[IMPL]** existe com testes; **[PARCIAL]**; **[PROP]** proposto, sem código; **[DECIDIR]** decisão humana; **[HIP]** hipótese.

## R1. Resolução da divergência D5

**Problema:** a revisão 1 está num commit (`4261e32`) criado a partir de `4a8556b`. Esse commit altera uma linha de `docs/roadmap.md` e uma de `docs/project-map.md`, que mudaram muito depois em `feat/block-5a`. O ensaio de integração sem efeito na árvore (`git merge-tree --write-tree feat/block-5a docs/adr-0004-execucao-5b`, 2026-12-17) confirma **conflito nesses dois arquivos e em nenhum outro**. O arquivo da ADR em si não conflita.

**Resolução adotada (sem rebase, merge, reset nem exclusão de branch):**

1. Esta revisão 2 é criada numa **branch filha** de `feat/block-5a`, a `docs/adr-0004-rev2`, para não ampliar o escopo da PR da 5A que aguarda revisão humana. A revisão 1 fica preservada no Anexo A, cercada como bloco literal.
2. As linhas de roadmap e project-map são escritas a partir do estado atual de `feat/block-5a`, e não do commit antigo. Assim as duas linhas conflitantes da revisão 1 deixam de ser necessárias.
3. A branch `docs/adr-0004-execucao-5b` fica **intacta** e passa a ser considerada **substituída**. Excluí-la é decisão humana (Z16).

## R2. Estado verificado em 2026-12-17 (substitui a seção 1 da revisão 1)

| Item | Revisão 1 (2026-12-14) | Estado real em 2026-12-17 (`feat/block-5a`) |
|---|---|---|
| 5A (chat, orquestrador, Task Manager) | Não implementada | **Implementada e testada localmente**; ADR 0003 aceita (H5); aguarda revisão humana da PR |
| A-M3/R-01: fonte única de governança | Três listas divergentes | **[IMPL]** `packages/agent-catalog/src/governance.ts` (ADR 0005, G2), lido como dado pelo verificador e importado pelo motor. A ADR 0005 continua **proposta** |
| R-02: leitura | Permitida por padrão | **[PARCIAL]** O universo de leitura é a árvore Git do commit-base, no Workspace Manager, mais `readDeny` ampliada. `readScope` por papel **não existe** |
| R-03: links e TOCTOU | Aberto | **[PARCIAL]**: tratado por construção **no caminho do contêiner** (exportação pelos objetos Git, transporte por tar, leitor estrito, coleta com `lstat`/`fstat`; ADR 0006). *(Atualizado em 2026-12-18: a coleta no host saiu da produção, que coleta só pelo tar (`6424d68`); a leitura do catálogo pelo runtime foi restringida (V-I10/R-06, `a1b12ba`). Ver R10.)* **Reaberto pela A1**: as ferramentas de arquivo escreveriam no workspace do host (Windows). Requisitos em SR-9 a SR-12 |
| Approval Service | Não existe | **[IMPL]** unidade, sem rota (ADR 0006, D11): uso único, 15 min, hash canônico, aprovador autodeclarado |
| Workspace Manager, Collector e Validator | Não existem | **[IMPL]**, sem chamador (D9, D10) |
| Sandbox Runner | Não existe | **[IMPL] desativado**: Docker Desktop/WSL 2, sem rede e sem montagem do host, tar com nonce, chamadas assíncronas com tempo-limite. `test:sandbox` 13/13 no ambiente real |
| Permission Engine | Sem chamador | Chamado pelo chat (prévia), pelo Workspace Manager (leitura) e pelo Validator (escrita). **Nenhuma ação de agente** passa por ele, porque não existe agente executando |
| Tool Registry e Gateway, Execution Coordinator, Review & Apply | — | **Não existem** (bloqueados até o aceite desta ADR) |

Pré-condições da revisão 1 (seção 1):
- **1 (5A):** cumprida localmente.
- **2 a 4 (A-M3, R-02, R-03):** cumpridas em código, mas dependem do aceite das ADRs 0005 e 0006.
- **5 (escopos de qa e devops):** **abertos**; ver Z5 e Z6.
- **6 (esta ADR):** em revisão.

## R3. Revisão das decisões técnicas S1–S20

| ID | Situação | Mudança proposta na revisão 2 |
|---|---|---|
| S1, S2 | Implementadas no Approval Service, sem rota | Acrescentar o requisito SR-1 (aprovador autenticado, seção R6) |
| **S3** | **Incompatível com o isolamento escolhido.** A revisão 1 punha o "Tool Gateway" **dentro do contêiner**, chamando o runtime. Com `--network none`, sem montagem e com transporte só por tar, **não existe canal** do contêiner para o runtime | **Ver A1 (mudança arquitetural principal)** |
| S4 | Implementada com `ls-tree`/`cat-file` (não com `git archive`) | Texto atualizado |
| S5 | Implementada | — |
| S6 | Coerente com A1 | — |
| S7, S10, S12 | Implementadas (Validator) | Acrescentados `excluded-path`, conflito arquivo/diretório, caixa em prefixos e `secret-path` |
| **S8** | A revisão 1 previa um diretório montado no contêiner | **Substituída** pelo transporte por tar (ADR 0006, D2). Coleta pelo leitor estrito, mais coleta por `lstat` para workspaces no host |
| S9 | Parcial: universo de leitura = árvore Git | `readScope` por papel: **Z17** |
| **S11** | Aplicação "numa branch local nova" por `git apply` **exigiria checkout no repositório do usuário**, ou seja, alteraria o working tree dele | **Ver A3** |
| S13 | Implementada e medida em parte (I14–I17) | — |
| S14 | Proposta | Mantida (fila de tamanho 1) |
| S15 | Proposta | O Publisher hoje só recusa `agentes://runtime/planning`. **Requisito SR-6:** recusar `agentes://runtime/execution` **antes** de existir qualquer emissor |
| S16 | Implementada no sandbox (saída descartada, `--log-driver none`) | — |
| S17, S18 | Implementadas no Sandbox Runner (falha fechada; órfãos por rótulo) | S18 completo depende do Execution Coordinator |
| S19 | Proposta | Detalhada em A1 e Z8 |
| S20 | Proposta | Mantida; ver Z12 |

## R4. Mudanças arquiteturais propostas

### A1 — O laço do agente roda no runtime; o contêiner só executa comandos fechados (substitui o "Tool Gateway dentro do contêiner")

```text
 runtime (host)                                              contêiner (descartável, sem rede)
 ┌──────────────────────────────────────────────┐
 │ Execution Coordinator (fila 1, estados)      │
 │   └─ laço do agente (modelo via Gateway, Z9) │
 │        pede ferramenta ─► Tool Registry       │
 │              │  (lista fechada por papel)     │
 │              ▼                                │
 │        Permission Engine.evaluate  ◄── TODA ação (S3, I27 dinâmico)
 │              │                                │
 │   ┌──────────┴───────────┐                    │
 │   │ read/list/write/patch│ comando fechado ───┼──► Sandbox Runner: tar(workspace) ─► comando ─► tar
 │   │ no workspace do host │ (ex.: testes)      │       (resultado validado como changeset)
 │   └──────────────────────┘                    │
 └──────────────────────────────────────────────┘
```

- **Ferramentas de arquivo** (`read_file`, `list_files`, `write_file`, `apply_patch`) rodam no runtime, sobre o workspace descartável do host. Cada chamada passa por `evaluate` (leitura ou escrita) **antes** de agir. Esse passa a ser o ponto único de autorização (ADR 0005, P5), e I27 vira testável dinamicamente.
- **Ferramentas de execução** (por exemplo, rodar testes) são **comandos fixos** da lista fechada. Cada execução é uma rodada do Sandbox Runner: o workspace entra por tar e a saída volta por tar.
  - **v1:** o laço recebe **só** o código de saída e o resultado da validação. O wrapper descarta a saída do comando (S16; `/tmp/agent.log` fica fora do tar).
  - Devolver saída de comando exige mudar o wrapper, por exemplo com um segundo fluxo limitado e enquadrado pelo nonce, e reabre S16, I28 e SR-3. **Decisão: Z18.**
  - **v1:** o tar de saída de um comando **nunca** é aplicado de volta ao workspace; comandos só verificam.
- **Vantagens:**
  - não há canal do contêiner para o runtime;
  - o modelo e as chaves nunca entram no contêiner (S6);
  - o resultado de cada rodada é revalidado (caminhos, conteúdo e modos).
- **Risco residual:** o Validator não valida o **significado**. Código no workspace pode forjar "testes passaram" para o modelo e para a pessoa. A revisão humana do changeset continua obrigatória.
- **Custo:** cada comando cria um contêiner (cerca de 1 a 15 s, medido em `test:sandbox`).
- **Alternativa rejeitada:** protocolo RPC por stdin/stdout entre o contêiner e o runtime. Daria ao código não confiável um canal ativo com o runtime, e o laço continuaria precisando ficar fora.
- **Alternativa a decidir (Z19):** rodar o laço num **processo filho** do runtime, sem tokens nem chaves além do necessário, em vez de no mesmo processo que guarda o token de escrita.

### A2 — Dependências para comandos dentro do contêiner

`node_modules` é `readDeny` e nunca é exportado. Comandos como typecheck ou testes precisam de dependências: **Z15** decide entre imagem própria com dependências pré-instaladas a partir do lockfile do commit-base (fixada por digest; recomendado) e "somente comandos sem dependências" na primeira versão.

### A3 — Aplicação sem tocar no working tree do usuário (substitui o S11 da revisão 1)

**Recomendado:** o runtime gera um **arquivo de patch** só a partir do changeset **validado**, mais o manifesto. A **pessoa** o aplica com `git apply --check` e depois `git apply`.
- O patch só tem arquivos de texto, sem modos, renomeações nem binários.
- O runtime confere `git apply --check` contra o commit-base num **diretório temporário fora do repositório**, por exemplo uma árvore exportada dos objetos, nunca no repositório da pessoa.
- **Rejeitado:** criar uma `git worktree` (a política trata worktrees como estado não confiável e o snapshot seguinte seria recusado; `AI-AGENT-POLICY.md`, "Estado inicial confiável").
- **Rejeitado:** criar `agentes/<task-id>` só com objetos (`commit-tree`). Grava objetos e uma ref no repositório da pessoa e **é um commit feito pelo runtime**, o que contraria a política.
- I29 passa a ser: "patch gerado só do changeset validado, `--check` fora do repositório, nada de commit, push ou alteração do repositório pela aplicação automática".

**Decisão: Z13.**

### A4 — Concessão por tarefa para caminhos restritos (G4)

Hoje `.github/**` é sempre negado, e o `devops-engineer` tem escrita efetiva **nula**. **Proposta:**
- a concessão vem só do registro de aprovação **já consumido** (`ApprovalRequest.restrictedGrants`), nunca de quem chama `evaluate` nem de argumento do modelo;
- os globs concedidos são caminhos literais ou globs fechados contidos em `writeScope ∩ restrictedWrite`, validados na aprovação;
- o changeset com caminho restrito exige registro de revisão de segurança **humana** antes da aplicação (revisão por agente não conta);
- a divergência com o verificador legado (código de saída 0 com `securityReview`; ADR 0005, G4) continua pendente e é decidida junto. *(Atualizado em 2026-12-18: decidida e implementada em `6424d68`: sem concessão = violação, código 1; código 3 reservado até existir concessão consumida no snapshot. A concessão por tarefa continua [PROP]. Ver R10.)*

**Decisão: Z6** (atualizada).

## R5. Decisões humanas Z1–Z12 (situação e recomendação) e novas Z13–Z17

| ID | Situação em 2026-12-17 | Recomendação |
|---|---|---|
| Z1 | Aceite desta ADR | Aceitar a **revisão 2** depois da revisão humana das ADRs 0005 e 0006, das quais esta depende |
| Z2 | Motor: Docker Desktop passou I01–I17 no ambiente real (ADR 0006, D1); Podman e VM não testados | Docker Desktop (WSL 2), com o perfil da ADR 0006 |
| Z3 | Fonte única **implementada** (ADR 0005, G2, proposta) | Aceitar junto com a ADR 0005 |
| Z4 | `package.json`, lockfiles e `.env*` **já são governança** | Confirmar |
| Z5 | **Aberto:** escopo de qa sem `apps/*/test/**` | Incluir `apps/*/test/**`, exceto os testes de governança (já protegidos pela lista) |
| Z6 | **Mudou:** `.github/**` é restrito (G4); devops sem escrita efetiva; verificador legado sai com 0 + `securityReview` | Concessão por tarefa (A4) e revisão de segurança humana obrigatória; no verificador, código de saída próprio |
| Z7 | Binários recusados **[IMPL]** | Manter |
| Z8 | Aberto | **v1:** `read_file`, `list_files`, `write_file` (texto, com limite de tamanho); comandos fixos só com Z15. Sem shell livre, sem gerenciador de pacotes, sem rede |
| Z9 | Aberto | Nenhum provedor até o aceite. Primeiro modelo local (Ollama); provedor externo só com redação e decisão por papel |
| Z10 | Aberto | Changesets e saídas em arquivo temporário do runtime, apagados ao fim da tarefa ou em no máximo 24 h |
| Z11 | Padrões aceitos pelo motor real (CPU 1, 1 GiB, 256 processos, 600 s, 512 MiB) | Confirmar |
| Z12 | Aberto | Somente leitura → docs → tests → write (S20) |
| **Z13** | Novo | Aplicação: patch aplicado pela pessoa (A3) |
| **Z14** | Novo | Separar os uids do wrapper e do agente (ADR 0006, seção 5) ou aceitar o risco residual mitigado pelo nonce |
| **Z15** | Novo | Imagem mínima própria com dependências pré-instaladas, fixada por digest (A2; ADR 0006, decisão humana 2) |
| **Z16** | Novo | Excluir a branch `docs/adr-0004-execucao-5b` (substituída) ou mantê-la como histórico |
| **Z17** | Não é decisão nova: é a **G5** da ADR 0005 (`readScope` por papel) | Seguir a diretriz humana de 2026-12-17 ("restrinja leitura a arquivos autorizados"): `readScope` por papel antes de qualquer envio a provedor (Z9) |
| **Z18** | Novo | Canal de saída de comandos para o laço (A1). Recomendação: **não** na v1 (só código de saída) |
| **Z19** | Novo | Laço do agente em processo filho sem tokens (A1) ou no processo do runtime |
| **Z20** | Novo | Autorização para alterar arquivos de governança necessários à implementação (`apps/runtime/src/tools/**`, `execution/**`, `permissions/**` para `grants`, rotas), nos moldes de G6/H4, por etapa e com revisão |
| **Z21** | Novo | Granularidade da aprovação: por tarefa, com o hash incluindo **digest da imagem e lista exata de comandos** (hoje o hash não os inclui; `approvalService.ts`), ou por comando |
| **Z22** | Novo | Risco residual: qualquer processo local com o token de escrita consegue aprovar (análogo a H2, ADR 0003). Aceitar, ou exigir confirmação adicional (ex.: código mostrado só no terminal do runtime) |
| **Z23** | Novo | Orçamentos do laço por tarefa: passos, chamadas de ferramenta, rodadas do sandbox, tempo total, tokens e custo |
| **Z24** | Novo | Local do workspace no host (diretório controlado pelo runtime, fora do repositório) e limpeza de órfãos no disco na inicialização |

## R6. Requisitos de segurança obrigatórios antes de qualquer execução real

| ID | Requisito | Estado |
|---|---|---|
| SR-1 | Aprovação só por rota local com token de escrita, `Origin` verificado (como as rotas de chat, K9) e identidade **da sessão**, nunca do corpo. Tela de aprovação mostra todos os parâmetros do hash | [PROP] |
| SR-2 | `evaluate` em **toda** ação do laço (A1), com teste dinâmico I27 | [PROP] |
| SR-3 | Saída de ferramenta devolvida ao modelo truncada e marcada como dado não confiável (prompt injection) | [PROP] |
| SR-4 | Fila de tamanho 1; cancelamento revoga a aprovação, derruba o contêiner e apaga o workspace (I18) | [PROP] |
| SR-5 | Reinício: aprovações e execuções em memória descartadas; órfãos removidos (I19, I20) | [PARCIAL] (órfãos) |
| SR-6 | Publisher recusa `agentes://runtime/execution` antes do primeiro emissor; eventos só com metadados (I28) | [PROP] |
| SR-7 | `test:sandbox` executado a cada atualização do Docker Desktop e antes de cada liberação | Processo |
| SR-8 | Revisão de segurança independente **humana** antes de S20, etapa 1 | [DECIDIR] |
| SR-9 | **Workspace no host (R-03 reaberto pela A1):** um único módulo de escrita confinado ao diretório do workspace, com `unsafePathReason`, caixa conferida contra o manifesto e contra os arquivos já criados, escrita com `wx` ou troca atômica sem seguir links, e nenhuma criação de link, junction ou modo especial. `apply_patch` recusa renomeação, modos `120000`/`160000` e binários | [PROP] |
| SR-10 | Mutação do workspace **serializada**: nenhuma ferramenta de arquivo enquanto uma rodada do sandbox está ativa; chamadas paralelas do modelo vão para fila | [PROP] |
| SR-11 | Limites de arquivos e bytes também para o **crescimento** do workspace durante o laço, não só na criação | [PROP] |
| SR-12 | Workspaces que sobram no disco após uma queda são removidos na inicialização (`removeTree`, sem seguir links); SR-5 trata só a memória | [PROP] |
| SR-13 | Argumentos de ferramenta validados por esquema estrito (campos desconhecidos recusados, tamanhos máximos); saída do modelo nunca exibida como HTML; orçamentos de Z23 aplicados com falha fechada; cancelamento no meio de uma escrita deixa o workspace descartável (nunca aplicado) | [PROP] |

## R7. Sequência revisada (nenhum passo ativa execução por padrão)

**Aceitar esta ADR (Z1) não autoriza implementação.** Cada passo abaixo exige autorização explícita própria. A S20, etapa 1, **é execução real** e tem portão próprio.

1. Revisão humana e aceite das ADRs 0005, 0006 e desta (Z1).
2. SR-6 (Publisher) e eventos de execução, sem emissor ativo.
3. Tool Registry, só com ferramentas de arquivo (A1), `evaluate` em cada chamada, SR-9 a SR-13 e I27 dinâmico.
4. Execution Coordinator: fila, estados, cancelamento e recuperação (I18–I20), com execução **desligada**.
5. Rotas de aprovação (SR-1) atrás de flag desligada.
6. Revisão de segurança independente + aceite humano (portão).
7. S20, etapa 1: revisores somente leitura com ferramentas determinísticas, sem modelo; depois Z9.
8. Aplicação por patch (Z13, A3); I29 revisado.

## R8. Revisão independente desta revisão 2

Revisão por subagente isolado e somente leitura, em 2026-12-17, sobre o rascunho desta revisão 2. **Não equivale a revisão humana.**

| Achado | Severidade | Tratamento |
|---|---|---|
| A1 contava com a saída do comando, mas o wrapper a descarta | Alta | v1 devolve só o código de saída; canal de saída vira Z18 |
| A1 reabre o R-03: ferramentas de arquivo escreveriam no workspace do host | Alta | R-03 rebaixado para PARCIAL; SR-9 a SR-12; o tar de comando não é aplicado de volta na v1 |
| Faltavam requisitos do laço (argumentos, orçamentos, HTML, cancelamento, isolamento do processo) | Média | SR-13, Z19, Z23 |
| "Falsificação de saída é irrelevante" era falso (o significado não é validado) | Média | Reescrito como risco residual |
| Implementar A1 altera arquivos de governança | Média | Z20 |
| Z17 contrariava a diretriz humana e duplicava a G5 | Média | Remetido à G5, com recomendação restritiva |
| A3 com worktree ou `commit-tree` conflitava com a política | Média | Só patch aplicado pela pessoa; `--check` fora do repositório; I29 revisado |
| Concessão por tarefa sem regras de origem e limite | Média | A4 detalhada |
| Faltavam decisões: granularidade e hash da aprovação, aprovador local, orçamentos, workspace no host | Média | Z21 a Z24 |
| R7 podia ser lida como autorização implícita | Média | Frase explícita em R7 |
| SR-1 citava K11 (log do proxy) em vez de K9 | Baixa | Corrigido |
| Commitar a revisão em `feat/block-5a` ampliaria a PR da 5A; anexo "byte a byte" geraria H1 e IDs duplicados | Baixa | Branch filha `docs/adr-0004-rev2`; anexo em bloco cercado com o SHA do blob |

## R9. Decisões humanas registradas (2026-12-17)

**A ADR continua proposta e não aceita** (Z1 pendente). As linhas abaixo são **diretrizes** aprovadas pela pessoa responsável: orientam o desenho, mas **nenhuma autoriza implementação**, download, build, execução de comandos, provedor externo ou mudança de permissão dos nove agentes. Cada implementação exige autorização própria, por etapa (Z20).

| ID | Decisão humana | Natureza | Consequência registrada |
|---|---|---|---|
| Z13 | Patch gerado pelo runtime e aplicado **manualmente pela pessoa**; o runtime **não modifica** o repositório original | Diretriz arquitetural | A3 e I29 revisado passam a ser o alvo; worktree e `commit-tree` descartados |
| Z14 | Manter a configuração atual de usuários na v1; **risco residual aceito formalmente**, mitigado pelo nonce, pela espera da morte dos processos e pelo leitor estrito. **Reavaliar** se o modelo de saída mudar (Z18) | Diretriz + aceite de risco | ADR 0006, seção 5: risco aceito; gatilho de reavaliação = qualquer canal de saída novo |
| Z15 | **Nenhuma execução de comandos na v1.** Imagem própria, fixada por digest e com dependências controladas, é **requisito** antes da liberação de comandos. **Não iniciar download nem build** | Diretriz | A v1 tem só ferramentas de arquivo (Z8 reduzida); comandos fixos ficam fora até nova decisão |
| Z16 | **Manter** `docs/adr-0004-execucao-5b`. Não excluir, não renomear, não criar tag de arquivo neste momento | Operacional | Branch intacta; citações nas ADRs 0005 e 0006 continuam válidas |
| Z17 (= G5) | **Não aprovada.** Exigida matriz exata de leitura dos nove agentes antes de nova solicitação | Pendente | Tratada na ADR 0005 |
| Z18 | **Não** retornar saída de comandos ao laço na v1; só código de saída | Diretriz | Mantém S16; como a v1 não executa comandos (Z15), vale para a primeira liberação de comandos |
| Z19 | Laço em **processo filho**, ambiente mínimo, **sem tokens** do runtime; implementação exige autorização própria | Diretriz | Tokens e Permission Engine ficam no processo principal |
| Z20 | Autorização **por etapa**; nunca autorização geral para os arquivos de governança | Governança | Cada passo da R7 pede um "sim" próprio |
| Z21 | Hash da aprovação inclui **digest da imagem** e **lista exata de comandos**; aprovação **por tarefa** | Diretriz | Mudança futura no Approval Service (não implementada) |
| Z22 | Confirmação adicional do aprovador por **código de uso único exibido no terminal** | Diretriz | Requisito da rota de aprovação (R7, passo 5) |
| Z23 | Orçamentos iniciais: **30 passos, 60 chamadas de ferramenta, 5 rodadas de sandbox, 30 minutos**; teto de tokens **pendente**, a definir com Z9 | Diretriz | Estouro → falha fechada, sem changeset |
| Z24 | Destino: `%LOCALAPPDATA%\agentes\workspaces`, com validação de caminhos e limpeza segura; implementação exige autorização própria | Diretriz | SR-9 e SR-12 apontam para esse diretório |
| Z19/Z24 (requisito, 2026-12-17) | O laço do agente **não tem permissão de escrita no workspace**; o diretório de workspaces é **acessível só ao usuário do runtime**. Motivo: V-I10 (ADR 0006), corrida com junction contra coleta por percurso do disco; a produção coleta só pelo tar (corrigido em `feat/block-5a`, commit `6424d68`). O tar de entrada deve vir dos objetos Git em memória, nunca do disco | Requisito arquitetural | Não autoriza implementar Execution Coordinator nem Tool Registry |

**Ainda pendentes antes de reapresentar esta ADR para decisão final (ordem definida pela pessoa; situação de 2026-12-18 em R10):**
1. ADR 0005: G4 (código de saída do verificador), matriz G5, Z5 (escopo do qa), Z6 (concessão do devops), demais pendências e aceite (G1).
2. ADR 0006: lacunas de teste, política de CI para `test:sandbox`, decisões de imagem, aceite.
3. Depois: Z1 (aceite desta ADR), Z8–Z12 e o teto de tokens de Z23.

## R10. Atualização de referências (2026-12-18)

**A ADR continua proposta e não aceita** (Z1 pendente). Esta seção só atualiza referências ao que foi realmente implementado em `feat/block-5a` (commits locais, sem push). **Nada aqui autoriza** Tool Registry, Execution Coordinator, rotas de aprovação, execução real, provedores externos ou execução de comandos; as diretrizes Z13–Z24 continuam diretrizes.

| Item | Situação em 2026-12-18 | Onde |
|---|---|---|
| G4 / divergência do verificador (A4, Z6) | **[IMPL]** sem concessão = violação (código 1); código 3 reservado e inalcançável; snapshot com `grants` recusado. Concessão por tarefa (A4) continua **[PROP]**; `devops-engineer` segue sem escrita efetiva | `6424d68`; ADR 0005, 5A/5B |
| G8 | **[IMPL]** `**/.lfsconfig` e `**/.husky/**` na governança | `6424d68` |
| G3 | **Ratificada documentalmente** (65 caminhos para `coordinator` e `developer`, iguais nas duas camadas; `packages/orchestrator/**` negado nas duas, inclusive arquivos novos) | ADR 0005, 5B |
| G5 (= Z17) | **Pendente**; nada alterado em `readScope`, catálogo, adaptadores ou Permission Engine | ADR 0005, 5B |
| Z5 / L6 | **Pendentes**; L6 não aceito. Pré-requisito novo: P1 verificado no CI remoto | ADR 0005, 5B |
| M3 e P1 (CI) | **[IMPL] localmente, não verificados remotamente**: duplicata do teste do verificador retirada do `verify-and-build`; artefato publicado construído em `build-pages-artifact` (runner novo, checkout limpo, sem cache, sem testes); `deploy` depende dos dois | `a1b12ba`; ADR 0005, 5B |
| P2 (CODEOWNERS) | Proposta documental; **não aplicada** (um único revisor humano, que é o autor) | ADR 0005, 5B |
| R-03 / V-I10 | Produção coleta só pelo tar (`6424d68`); leitura do catálogo restrita, hardlink recusado (`a1b12ba`); corrida residual de três trocas registrada como Baixa | ADR 0006, seções 4, 5 e 8 |
| SR-5 / I18–I20, SR-2 / I27, SR-6 / I28, I29 | **Bloqueios de liberação** (ADR 0006, seção 8); só a remoção de órfãos na inicialização está testada | ADR 0006, seção 8 |
| SR-7 (`test:sandbox`) | Política documentada; última execução 13/13 em 2026-12-18 (Docker 29.9.2, imagem por digest) | ADR 0006, seção 8 |
| Dependências | `npm audit` do dashboard acusa vulnerabilidade **crítica** no Vite 6.4.5 (GHSA-p4f5-76q4-ffq7, servidor de desenvolvimento exposto em rede; correção em 6.4.6). Atualização **não autorizada** nesta etapa; o passo de auditoria do CI falharia | Decisão humana pendente |

Pendências antes de reapresentar esta ADR: aceite das ADRs 0005 (G1) e 0006; G5, Z5 e L6; P1 verificado remotamente; correção da dependência do Vite; depois Z1, Z8–Z12 e o teto de tokens de Z23.

**Atualização de 2026-12-18 (posterior à tabela acima; a linha "Dependências" fica como registro):**
- **Vite atualizado para 6.4.6** em `apps/dashboard` (autorização humana), commit local `c595921` em `feat/block-5a`: GHSA-p4f5-76q4-ffq7 **eliminada localmente**; `npm audit` com 0 vulnerabilidades no dashboard e no runtime; só `package.json` e a entrada do Vite no lock mudaram.
- Evidências locais sobre `c595921`: réplica do CI **23/23** (scripts 166 + 2 pulados, scope-check 61, orquestrador 284, runtime 220 + 1 pulado, publisher 30, dashboard 77, builds, CSP e `check-bundle`); `test:sandbox` **13/13** (Docker 29.9.2, imagem por digest); G3 65/65 nas duas camadas. Registro completo: ADR 0005, seção 5C (commit `33168b0`).
- M3 e P1: implementados localmente, **não verificados no CI remoto** (última execução remota: 2026-12-15, anterior a eles).
- Continuam pendentes: G5, Z5 e L6 (L6 não aceito); riscos residuais da ADR 0005 (5B/5C) e da ADR 0006 (seção 8).
- Pendências atualizadas antes de reapresentar esta ADR: aceite das ADRs 0005 (G1) e 0006; G5, Z5 e L6; M3/P1 verificados remotamente (exige revisor humano e autorização de push); depois Z1, Z8–Z12 e o teto de tokens de Z23. **Nada disto autoriza implementação.**

**Atualização de 2026-12-19 (posterior às duas anteriores, que ficam como registro; a ADR continua proposta e não aceita):**
- **Base atualizada:** as evidências acima são sobre `c595921`, e "commit `33168b0`" identifica o commit que criou a seção 5C da ADR 0005, não o estado atual. Hoje `feat/block-5a` está em `ba1aa10` (só documentação depois de `0b4a87a`, o último commit de código); nada foi enviado ao remoto. `feat/block-5a` descende de `feat/runtime-blocks-1-2` (PR #1, que contém só os Blocos 1–4); nenhuma PR cobre o 5A nem esta ADR.
- **Publisher (RV-B-L1, revisão independente de 2026-12-18):** corrigido em `0b4a87a` com autorização expressa: só o DTO validado, reserializado na forma canônica, é gravado; JSON não canônico (chave duplicada, escape `\u`) é recusado. Documentado em `0e4f1bb` e `58b0804`. Relação com esta ADR: SR-6 (Publisher recusa eventos de execução) continua pendente; a correção não o implementa.
- **Evidências locais atuais:** réplica do CI **23/23** sobre `58b0804` (publisher **50**, eram 30; demais contagens iguais às de cima); `test:sandbox` **13/13** (2026-12-19T00:39:59Z); `npm audit` 0; G3 **67/67** nas duas camadas (os mesmos globs; os 2 arquivos a mais são documentos novos em `docs/**`).
- **CI remoto:** M3, P1 (CI) e a correção do Publisher continuam **não verificados**. O workflow só dispara em `push`/`pull_request` para a `main` e em `workflow_dispatch`; a rota de validação é decisão humana pendente.
- **Achados da revisão independente que afetam esta ADR (não corrigidos; exigem autorização):** RV-B-M1 (o fluxo de referência monta o tar de entrada lendo o disco; o requisito é exportar dos objetos Git em memória), RV-B-M2 (o hash da aprovação não cobre digest da imagem, argv exato e limites; `runInSandbox` não exige aprovação consumida; reforça Z21) e a ausência de teste que impeça um chamador de produção para sandbox, aprovação e workspace antes do 5B. Detalhe: `docs/matriz-requisitos.md`, seção "Revisão independente".
- Pendências antes de reapresentar esta ADR: as mesmas da atualização anterior, mais RV-B-M1 e RV-B-M2 como requisitos de 5B-3 e 5B-9 (`docs/plano-conclusao.md`, seção 4). **Nada disto autoriza implementação.**

## R11. Aceite (Z1) — 2026-12-23

**Declaração do responsável, literal:** "ACEITO A ADR-0004 REV.2, COM A S20 ATRÁS DE UM PORTÃO PRÓPRIO." (Felipe, 2026-12-23, no "Adendo 2" da missão de conclusão.)

| Campo | Valor |
|---|---|
| Versão aceita | Revisão 2: seções R1–R10 e Anexo A deste arquivo |
| Identificação do texto | blob Git `ab4946dcea7faad232c10bfeb1b62449f0c0190e`; SHA-256 do arquivo `b2efd2231e51ad36cca965d5255de9bf20a8c4eb608296564f7c6e2d931f7a83`; último commit `2247952` (branch local `docs/adr-0004-rev2`, integrada por merge em `feat/block-5b` sem rebase) |
| Conferência | O blob integrado em `feat/block-5b` é idêntico ao da branch (`git rev-parse` nos dois lados); nenhuma alteração entre a revisão apresentada e a aceita |
| Responsável | Felipe (pessoa responsável pelo projeto) |
| Data | 2026-12-23 |
| Registro redigido por | Claude (agente); o registro **não** é revisão nem aprovação independente |

**Escopo do aceite:**
1. A revisão 2 passa a ser a **arquitetura de referência** do Bloco 5B: A1 (laço no runtime, contêiner só para comandos fechados), A3 (patch aplicado pela pessoa), A4 (concessão por tarefa, ainda proposta) e os requisitos SR-1 a SR-13.
2. As diretrizes de R9 (Z13–Z24) continuam valendo como estão, inclusive **Z15** (nenhuma execução de comandos na v1; sem download nem build de imagem), **Z9** (nenhum provedor) e **Z22** (código de uso único no terminal).
3. **Autorização por etapa (Z20).** O mesmo Adendo 2 autoriza implementar, em ordem, 5B.1 a 5B.7:
   - ciclo de vida;
   - Execution Coordinator;
   - aprovação vinculada à execução exata;
   - processo filho sem tokens;
   - orçamentos;
   - integração com o sandbox;
   - integração com chat e dashboard.

   Isso cobre os passos 2 a 5 de R7 e a preparação dos passos 6 e 7, sem ativá-los. A autorização vale **para essas etapas e para os arquivos de governança que elas exigem** (`apps/runtime/src/execution/**`, `tools/**`, `approval/**`, rotas e testes correspondentes). Não é autorização geral para arquivos de governança.

**Fora do aceite (continuam pendentes ou proibidos):**
- **S20 (execução real), em todas as etapas:** atrás de portão próprio, **desligado**. Testes verdes não o abrem. A ativação exige autorização específica posterior do responsável e, antes da etapa 1, a revisão de segurança independente **humana** (SR-8, R7 passo 6).
- **ADRs 0005, 0006 e 0007:** continuam propostas. A recomendação de Z1 era aceitar esta ADR depois delas; o responsável a aceitou antes. Fica registrado o risco de a implementação depender de controles dessas ADRs (fonte única de governança, sandbox, Approval Service) que existem em código e têm testes, mas não foram aceitos.
- **Decisões ainda abertas:** G5/Z17, Z5, Z6/A4, Z8, Z10–Z12 e o teto de tokens de Z23. Sem teto, o orçamento de tokens fica em **zero** (nenhuma chamada de modelo).
- **Também fora do aceite:** aplicação de patch (R7 passo 8, I29), comandos no contêiner (Z15) e provedores (Z9).

## Anexo A — Revisão 1 (2026-12-14), texto integral preservado

Origem: `4261e32:docs/architecture/adr-0004-bloco-5b-execucao-controlada.md` (blob `fb2cedf2a61454941dc4d57a8d26257230c53801`). Mantido como registro histórico; **substituído** pelas seções R1–R8 onde divergir.

~~~~markdown
# ADR 0004 — Bloco 5B: execução controlada, isolamento e changesets (proposta)

**Status:** proposta, **revisão 1** (2026-12-14). **Não aceita. Nada deste documento está implementado.** Execução de agentes, Docker, isolamento, rede e chamadas a provedores continuam **desativados**. Este documento não altera permissões, listas de governança, contratos nem configuração; toda decisão marcada como humana continua pendente.
**Escopo:** como uma tarefa planejada na 5A (ADR 0003) poderá, no futuro, ser aprovada por uma pessoa, executada por um agente em workspace descartável e isolado, e devolvida como changeset revisável, aplicado ao projeto somente com aprovação humana.
**Relacionado:** ADR 0001 (runtime próprio; Arquitetura B; auditoria R-01–R-06; A-M3), ADR 0002 (observabilidade e publicação), ADR 0003 (5A; seção 12.4 exige esta ADR), `docs/event-contract.md`, `standards/SECURITY-BASELINE.md` (§3.14), `standards/AI-AGENT-POLICY.md` (§3, §4, §7).
**Natureza:** redigida pelo mesmo modelo que implementou os Blocos 1–4. Não é revisão independente e não substitui aceite humano.

Legenda: **[IMPL]** existe hoje, com testes; **[PROP]** proposto aqui, sem código; **[BLOQ]** depende de bloqueio de segurança ou de decisão humana; **[HIP]** hipótese ou valor ainda não medido.

Espaços de identificadores: **S1–S20** são decisões técnicas desta ADR; **Z1–Z12** são decisões humanas pendentes desta ADR; **I01–I30** são testes de isolamento e segurança obrigatórios. Não confundir com R1–R17/D/Q/H/K/T/V (ADR 0003) nem com R-01–R-06 (auditoria humana, ADR 0001).

## 1. Contexto e pré-condições

A ADR 0001 decidiu a **Arquitetura B**: agentes escritores executam em contêiner isolado, com cópia do commit-base; o resultado é um patch coletado, validado e aplicado somente após aprovação humana. A ADR 0003 dividiu o Bloco 5 e deixou a 5B bloqueada até existir uma ADR própria de execução (seção 12.4). Esta é essa ADR.

Estado verificado no código em 2026-12-14 (branch `feat/runtime-blocks-1-2`, `4a8556b`):

| Item | Estado | Evidência |
|---|---|---|
| Permission Engine | **[IMPL] parcial**: decide `publish`, `execute`, `network`, `model`, `read`, `write`; instanciado em `apps/runtime/src/app.ts:63`, **sem nenhum chamador** de `evaluate` | `apps/runtime/src/permissions/engine.ts` |
| Isolamento | Fixo em desativado (`isolationEnabled: false`); toda escrita é negada com `isolation-unavailable` | `apps/runtime/src/config.ts` |
| Contrato de eventos 1.0 | **[IMPL]**: tipos `execution` (`queued`, `running`, `succeeded`, `failed`, `cancelled`), `result`, `evidence`, `review`, `blocker` já existem; o contrato proíbe guardar prompts e respostas | `docs/event-contract.md` §7 |
| Model Gateway | **[IMPL] desativado**, sem rota e sem chamador; chaves só com prefixo `AGENTES_*` | `apps/runtime/src/models/` |
| 5A (chat, orquestrador, Task Manager) | **Não implementada**; ADR 0003 é proposta (H1–H6 pendentes) | ADR 0003 |
| Executor, workspace, contêiner, changeset, aprovação | **Não existem** | — |

Pré-condições obrigatórias antes de qualquer código desta ADR (todas pendentes):

1. ADR 0003 aceita (H5) e a 5A implementada até o passo 5 (Task Manager e Unit of Work), porque a 5B parte de uma tarefa `planned` da 5A.
2. **A-M3 / R-01** resolvidos: lista de governança completa e fonte única (hoje há três listas divergentes: `AI-AGENT-POLICY.md`, `GOVERNANCE_GLOBS` e `scripts/agent-scope-check.mjs`).
3. **R-02** resolvido: leitura deixa de ser permitida por padrão (proposta S9: lista de permissão aplicada na exportação do workspace).
4. **R-03** resolvido para o caminho de execução: links, hardlinks e TOCTOU tratados por construção (S8, S12) e por teste (I05–I10).
5. Escopos dos agentes revistos com decisão humana: `qa-engineer` (escopo não cobre `apps/*/test/**`, onde estão os testes reais) e `devops-engineer` (único escopo é `.github/workflows/**`, área que a correção de A-M3 propõe proteger).
6. Esta ADR aceita (Z1–Z12) e os testes de isolamento I01–I30 aprovados no ambiente real do responsável.

## 2. Escopo e fora de escopo

**Dentro (quando liberado):** aprovação humana por tarefa; workspace descartável; execução de **um** agente por vez em contêiner; ferramentas por lista fechada; coleta de changeset; validação; revisão humana; aplicação em branch local nova; eventos e auditoria; cancelamento; recuperação.

**Fora:** push, PR, merge, deploy, `workflow_dispatch`, release (o Permission Engine continua negando `publish` para todos os agentes); escrita direta no repositório original; acesso do contêiner ao `.git` original, ao Docker host, a segredos ou à rede por padrão; execução paralela de vários agentes na mesma tarefa (adiada); persistência em banco (Bloco 7); VPS.

## 3. Decisões técnicas propostas

| ID | Decisão | Motivo |
|---|---|---|
| S1 | **Nada executa sem aprovação humana explícita por tarefa**, vinculada ao hash do plano aprovado, de uso único e com validade curta | `AI-AGENT-POLICY.md` §3; prévia da 5A nunca é autorização (R14 da ADR 0003) |
| S2 | **O orquestrador não aprova, não executa e não concede permissões**; nenhum agente aprova a própria tarefa nem altera o próprio escopo | `AI-AGENT-POLICY.md` §7 |
| S3 | **Toda ação de agente passa pelo Permission Engine** no runtime (fonte de verdade); o contêiner não decide nada | Defesa em profundidade; motor hoje sem chamador |
| S4 | **Workspace descartável fora do repositório**, criado pelo runtime a partir dos objetos Git do commit-base (`git archive`/leitura de árvore), **sem `.git`**, apagado ao fim | Contêiner nunca vê histórico, credenciais do Git nem o working tree do usuário |
| S5 | **Contêiner sem rede por padrão** (`--network none`) | Impede exfiltração e chamadas não autorizadas |
| S6 | **Modelos só pelo Model Gateway, no processo do runtime, fora do contêiner**; o contêiner não recebe chaves | Chaves ficam onde já estão; R-02 e política de envio decidem o que sai |
| S7 | **Resultado é sempre um changeset** (diff + manifesto), nunca escrita no original | Arquitetura B |
| S8 | **Changeset gerado fora do contêiner**, comparando o workspace com a árvore-base num diretório controlado pelo runtime, com `lstat` (sem seguir links) | O contêiner não produz o próprio diff; links não são seguidos (R-03) |
| S9 | **Leitura por lista de permissão na exportação**: só entram no workspace os caminhos permitidos ao papel; `READ_DENY_GLOBS` ampliada e segredos nunca exportados | R-02: o agente não pode ler o que não foi copiado |
| S10 | **Validação do changeset pelo Permission Engine, caminho a caminho**: governança, escopo do papel, caixa, caminhos inseguros; qualquer recusa invalida o changeset inteiro | Defesa em profundidade sobre o resultado |
| S11 | **Aplicação só por ação humana**: `git apply --check` e aplicação numa **branch local nova** a partir do commit-base; commit/push continuam com a pessoa | `AI-AGENT-POLICY.md` §3 ("Fazer commit ou push") |
| S12 | **Changeset recusa links simbólicos, hardlinks, arquivos especiais, mudanças de modo executável e binários** (salvo decisão Z7) | R-03; superfície mínima |
| S13 | **Limites fixos de CPU, memória, processos, disco e tempo** por execução, com encerramento forçado | Esgotamento; tarefas sem fim |
| S14 | **Um executor por vez** (fila de tamanho 1 na primeira versão) | Simplicidade; reduz concorrência e custo |
| S15 | **Eventos do contrato 1.0 sem tipos novos**: `task` (`queued`/`running`/terminais), `assignment`, `execution`, `result`, `evidence` (só metadados e hashes), `review`, `blocker`; `source` próprio `agentes://runtime/execution` | Reuso do contrato; o Publisher deve recusar esse `source` (como faz a ADR 0003 com o de planejamento) |
| S16 | **Sem conteúdo em logs e eventos**: nada de prompts, respostas, código ou diffs em eventos; diffs ficam no armazenamento de changesets com retenção definida | Contrato de eventos §8; baseline §3.11 |
| S17 | **Falha fechada em toda dúvida**: imagem não verificada, motor de contêiner sem modo exigido, limite não aplicável, validação inconclusiva → execução recusada | Secure by default |
| S18 | **Recuperação sem retomada automática**: após reinício, execuções em andamento viram `failed` com motivo, workspaces órfãos são apagados e nada é reexecutado sem nova aprovação | Evita efeito duplicado |
| S19 | **Ferramentas por lista fechada e argumentos estruturados** (sem shell livre na primeira versão) | `AI-AGENT-POLICY.md` §4; baseline §3.14 |
| S20 | **Liberação gradual**: primeiro agentes somente leitura (revisões, análise), depois `docs-only`, depois `tests-only`, por último `workspace-write` | Ganho de confiança por etapa |

## 4. Componentes

Todos **[PROP]**, exceto os marcados.

| Componente | Responsabilidade | Onde roda |
|---|---|---|
| **Approval Service** | Registrar aprovação humana (S1): tarefa, hash do plano, agente, ferramentas, rede, limites, validade; uso único | runtime |
| **Execution Coordinator** | Fila (S14), máquina de estados, cancelamento, recuperação (S18), eventos (S15) | runtime |
| **Workspace Manager** | Criar workspace a partir da árvore-base com lista de permissão (S4, S9); recusar links e especiais (S12); apagar ao fim | runtime (host) |
| **Sandbox Runner** | Iniciar contêiner com o perfil da seção 6; impor limites; coletar código de saída; encerrar | runtime → motor de contêiner |
| **Tool Gateway** | Lista fechada de ferramentas por papel (S19); cada chamada passa pelo Permission Engine (S3) | dentro do contêiner (cliente) + runtime (decisão) |
| **Model Gateway** | **[IMPL]** desativado; usado só pelo runtime (S6), se e quando Z9 autorizar | runtime |
| **Changeset Collector** | Comparar workspace × base fora do contêiner (S8); gerar diff + manifesto | runtime (host) |
| **Changeset Validator** | S10, S12, limites de tamanho, varredura de segredos | runtime |
| **Review & Apply** | Mostrar o changeset; aplicar em branch nova só com ação humana (S11) | dashboard (tela) + runtime (aplicação) |
| **Permission Engine** | **[IMPL]**, com listas corrigidas (A-M3/R-01/R-02) | runtime |

```text
 Chat (5A) ─► plano `planned` ─► [pessoa aprova: Approval Service] ─► Execution Coordinator
                                                                       │
     ┌───────────────── runtime (host, loopback) ──────────────────────┼─────────────────┐
     │ Workspace Manager: árvore-base → dir temporário (sem .git, lista de permissão)    │
     │        │                                                                          │
     │        ▼                                                                          │
     │ Sandbox Runner ──► CONTÊINER (sem rede, sem segredos, não root, fs raiz só leitura,│
     │                     /workspace montado, limites)  ── Tool Gateway ──► Permission  │
     │                                                                          Engine   │
     │ Changeset Collector (lstat, fora do contêiner) ─► Validator (Permission Engine,   │
     │ segredos, tamanho, links) ─► changeset `available` ─► revisão humana               │
     │                                                        │                          │
     │                                    pessoa aplica ──► branch local nova (git apply) │
     └───────────────────────────────────────────────────────────────────────────────────┘
   Nunca: push, PR, merge, deploy; nunca o .git original no contêiner; nunca chaves no contêiner.
```

## 5. Fluxo de uma execução

1. **Origem:** tarefa `planned` da 5A, com agente, papel e escopo do catálogo (nove agentes, sem alteração).
2. **Prévia:** o runtime mostra o que seria permitido (Permission Engine), os caminhos exportados, ferramentas, limites e a ausência de rede. Prévia não autoriza.
3. **Aprovação humana (S1):** a pessoa aprova a tarefa; o registro guarda o hash do plano e dos parâmetros. Qualquer mudança no plano invalida a aprovação. Validade proposta: 15 min [HIP]; uso único.
4. **Fila:** `task` → `queued`; `execution` → `queued`.
5. **Workspace (S4, S9, S12):** árvore-base exportada com a lista de permissão do papel; links, hardlinks e especiais recusados; manifesto com hash de cada arquivo exportado.
6. **Execução:** contêiner com o perfil da seção 6; `execution` → `running`. Ferramentas via Tool Gateway; cada chamada decidida pelo Permission Engine.
7. **Término:** saída normal, limite atingido, cancelamento ou falha; contêiner removido.
8. **Coleta (S8):** diff calculado fora do contêiner contra o manifesto; `result` → `pending`.
9. **Validação (S10, S12):** qualquer violação → `result` `failed` + `blocker`; nada é oferecido para aplicação.
10. **Revisão humana:** `review` `pending` → `approved` ou `changes_requested`. Revisões por agentes podem anexar achados, mas **não** valem como aprovação humana.
11. **Aplicação (S11):** só com ação humana; `git apply --check` contra o commit-base numa branch local nova; conflito → recusa, sem resolução automática.
12. **Fim:** `task` → `completed`/`failed`/`cancelled`; workspace apagado; resultado resumido no chat (sem conteúdo sensível).

## 6. Isolamento proposto

### 6.1 Camadas

| Camada | Controle | Estado |
|---|---|---|
| Processo do runtime | Loopback, token, Permission Engine, sem shell para o agente | [IMPL] parcial |
| Sistema de arquivos | Workspace fora do repositório, sem `.git`, lista de permissão; contêiner só vê `/workspace` | [PROP] |
| Contêiner | Perfil abaixo | [PROP] |
| Sistema operacional | Usuário não administrador; motor de contêiner sem privilégio de administrador quando possível | [PROP] / [HIP] |

### 6.2 Perfil do contêiner (mínimo)

- Imagem fixada por digest, construída a partir de base mínima, verificada antes do uso (S17); sem ferramentas de rede.
- Usuário não root (UID fixo), `--read-only` no sistema de arquivos raiz, `tmpfs` pequeno para `/tmp`.
- `--cap-drop=ALL`, `--security-opt no-new-privileges`, perfil seccomp padrão do motor (ou mais restrito), sem `--privileged`, sem dispositivos.
- `--network none` (S5).
- Montagem única: o workspace em `/workspace` (leitura e escrita só para agentes escritores; somente leitura para os demais). Nenhuma montagem do host, do socket do motor de contêiner, do diretório do usuário ou do repositório original.
- Ambiente limpo: nenhuma variável do host; só as definidas pelo runtime (sem segredos).
- Limites (S13), valores iniciais [HIP], a medir: CPU 1, memória 1 GiB sem swap, 256 processos, workspace até 512 MiB, tempo 10 min, saída padrão até 1 MiB.

### 6.3 Plataforma

O ambiente de desenvolvimento atual é Windows 11. Docker Desktop usa uma VM (WSL 2 ou Hyper-V); o comportamento de montagens, permissões, links e limites nessa combinação **precisa ser verificado por teste** (I01–I30) antes de qualquer liberação [HIP]. Alternativas na seção 13.

## 7. Permissões por agente (sem alteração do catálogo)

| Agente | `accessMode` / `writeScope` atual | Execução proposta na 5B | Observação / decisão |
|---|---|---|---|
| coordinator | `workspace-write` / `**` | Escrita no workspace limitada pelo motor (governança sempre negada) | Política exige autorização explícita por tarefa (ADR 0001, achado informativo); S1 cobre |
| developer | `workspace-write` / `**` | Idem | R-01 restringe `package.json`, lockfiles, `.env*` (Z4) |
| code-reviewer | `read-only` | Leitura do workspace; changeset vazio obrigatório | Primeira etapa (S20) |
| security-reviewer | `read-only` | Idem | Idem |
| architect | `read-only` | Idem | Idem |
| accessibility-ux-reviewer | `read-only` | Idem | Idem |
| documentation-engineer | `docs-only` / `README.md`, `docs/**` | Escrita só nesses caminhos | Segunda etapa |
| qa-engineer | `tests-only` / `scripts/**/*.test.mjs` (com exceções), `apps/dashboard/src/**/*.test.ts(x)` | Escrita só no escopo | **Escopo não cobre `apps/*/test/**`** (Z5) |
| devops-engineer | `ci-cd-without-publish` / `.github/workflows/**` | Escrita só no escopo; revisão de segurança obrigatória | **Conflito com a proteção de `.github/workflows/**` proposta para A-M3** (Z6) |

Nenhum agente recebe `publish`, `network` ou `model` diretamente. Alterações nesta tabela exigem decisão humana; esta ADR não as aplica.

## 8. Segredos e dados

- O contêiner nunca recebe chaves, tokens do runtime, token de escrita do chat, credenciais do Git ou do GitHub.
- A exportação (S9) aplica `READ_DENY_GLOBS` ampliada (proposta da revisão 6 da ADR 0003: `.ssh`, `.aws`, `.git-credentials`, `.pgpass`, `.docker/config.json`, `*.kdbx`, `*.jks`, `*.keystore`, `.gnupg`, `.kube`, `.claude`) **e** lista de permissão por papel.
- O changeset passa por varredura de segredos (padrões de chaves conhecidas e alta entropia) antes de ser oferecido; achado → `blocker`, sem aplicação.
- Envio de conteúdo a provedores: **proibido** até decisão Z9 (que depende de R-02 resolvido); quando autorizado, só pelo Model Gateway, com redação e registro de metadados (sem conteúdo).

## 9. Auditoria e logs

- Eventos (S15) com metadados: IDs, papel, estado, códigos de motivo, hashes do manifesto e do changeset, contagens, duração, limites atingidos. Sem conteúdo (S16).
- Registro de aprovação: quem (pessoa local), quando, hash do plano, parâmetros aprovados, validade.
- Saída do contêiner: guardada só no armazenamento de execução, com limite de tamanho e retenção definida (Z10); nunca em `/api/status`, no snapshot público ou em logs do runtime.
- O Publisher recusa eventos com `source` de execução (falha fechada), como na ADR 0003 para planejamento.

## 10. Falhas, cancelamento e recuperação

| Situação | Comportamento |
|---|---|
| Cancelamento pela pessoa | Contêiner encerrado (sinal, depois remoção forçada); `execution` `cancelled`; changeset descartado; workspace apagado |
| Limite de tempo/memória/processos | Encerramento; `execution` `failed` com motivo; sem changeset |
| Falha do motor de contêiner ou da imagem | Falha fechada (S17); `blocker` |
| Validação recusa o changeset | `result` `failed`; `blocker`; nada a aplicar |
| Conflito na aplicação | Recusa; pessoa decide (nova tarefa ou resolução manual) |
| Reinício do runtime | S18: execuções abertas → `failed` (`runtime-restarted`); contêineres e workspaces órfãos removidos na inicialização; sem retomada automática |
| Aprovação expirada ou plano alterado | Execução recusada; nova aprovação necessária |

## 11. Changeset

- **Formato:** diff unificado de texto + manifesto JSON (commit-base, tarefa, agente, papel, lista de arquivos com operação e hash antes/depois, tamanho, resultado da validação).
- **Limites [HIP]:** até 200 arquivos e 1 MiB de diff por changeset; acima disso, recusa com motivo.
- **Proibidos (S12):** links, hardlinks, arquivos especiais, mudança de modo executável, binários (salvo Z7), caminhos fora do escopo ou de governança.
- **Revisão:** tela no dashboard (LOCAL apenas) com diff em texto puro; nunca no DEMO ou no PUBLICADO.
- **Aplicação (S11):** branch local nova `agentes/<task-id>` a partir do commit-base; o runtime não faz commit nem push. Commit, push e PR continuam ações humanas.

## 12. Testes obrigatórios antes de qualquer liberação (I01–I30)

Todos automatizados quando possível, executados no ambiente real (Windows + motor de contêiner escolhido) e registrados com evidência.

| ID | Verifica |
|---|---|
| I01–I04 | Sem rede (DNS, TCP, UDP, loopback do host); sem acesso ao socket do motor; sem dispositivos; sem privilégios (`cap`, `setuid`) |
| I05–I10 | Links simbólicos, hardlinks, junctions, arquivos especiais e nomes reservados do Windows na exportação e no changeset; TOCTOU (troca de arquivo por link durante a execução) |
| I11–I13 | Contêiner não vê `.git`, o repositório original, o diretório do usuário nem variáveis do host |
| I14–I17 | Limites de CPU, memória, processos (fork bomb), disco e tempo encerram a execução com o motivo certo |
| I18–I20 | Cancelamento em cada estado; reinício do runtime com execução aberta; limpeza de órfãos |
| I21–I24 | Validator recusa governança, fora de escopo, caixa divergente, segredos, binários, modo executável, tamanho |
| I25–I26 | Aprovação: expirada, reutilizada, plano alterado, agente tentando aprovar, orquestrador tentando aprovar |
| I27 | Permission Engine consultado em toda ação (teste estático e dinâmico); nenhuma ação sem decisão |
| I28 | Nenhum conteúdo em eventos, logs, `/api/status` ou snapshot público |
| I29 | Aplicação: `git apply --check`, branch nova, conflito recusado, nada de commit/push |
| I30 | Regressão completa dos Blocos 1–4 e da 5A (mesmos comandos do CI) |

## 13. Alternativas consideradas

| Alternativa | Prós | Contras |
|---|---|---|
| **Contêiner (proposta)** | Padrão conhecido; limites e rede controláveis; descartável | Depende do motor e da VM no Windows [HIP]; superfície do motor |
| Só outra conta do SO, sem contêiner | Sem dependência extra | Sem limite de rede/recursos simples; isolamento de arquivos frágil |
| VM dedicada (Hyper-V / WSL dedicada) | Isolamento mais forte | Custo operacional e de desempenho maior |
| Serviço de sandbox remoto | Isolamento fora da máquina | Envia código a terceiros (R-02, privacidade); custo; contra local-first |
| Execução direta no host | Simples | **Rejeitada**: viola Arquitetura B |

## 14. Decisões humanas pendentes (Z1–Z12)

| ID | Decisão | Recomendação técnica |
|---|---|---|
| Z1 | Aceitar esta ADR (ou pedir revisão) | Revisar após a 5A chegar ao passo 5 |
| Z2 | Motor de contêiner (Docker Desktop, Podman, outro) e modo sem privilégio | Escolher o que passar em I01–I30 no Windows atual |
| Z3 | Corrigir A-M3/R-01 e definir a fonte única da lista de governança | Lista única no Permission Engine; demais verificam por teste |
| Z4 | Restringir `package.json`, lockfiles e `.env*` para `developer`/`coordinator` | Sim (R-01) |
| Z5 | Escopo do `qa-engineer` incluir `apps/*/test/**` | Sim, com exclusão dos testes de governança |
| Z6 | `devops-engineer` × proteção de `.github/workflows/**` | Manter o escopo, exigir revisão de segurança obrigatória e aprovação humana por tarefa |
| Z7 | Binários em changesets | Proibir na primeira versão |
| Z8 | Ferramentas permitidas por papel (lista fechada) | Começar só com leitura/edição de arquivos no workspace; nenhum interpretador ou gerenciador de pacotes |
| Z9 | Envio de conteúdo a provedores (qual, por papel, com redação) | Só após R-02; começar por Ollama local |
| Z10 | Retenção de saídas e changesets | Em memória/arquivo temporário, apagado ao fim da tarefa ou em 24 h |
| Z11 | Limites (seção 6.2) | Medir e fixar com I14–I17 |
| Z12 | Ordem de liberação dos papéis (S20) | Somente leitura → docs → tests → write |

## 15. Sequência incremental proposta

Cada passo termina com I30 (regressão completa) verde; nenhum passo ativa execução por padrão.

1. Pré-condições da seção 1 (5A até o passo 5; A-M3/R-01/R-02/R-03; Z3–Z6).
2. Approval Service + máquina de estados de execução, **sem executor** (eventos e testes I25–I26).
3. Workspace Manager + Changeset Collector/Validator, **sem contêiner** (exportação e coleta sobre diretórios de teste; I05–I10, I21–I24).
4. Sandbox Runner atrás de flag desligado (`AGENTES_RUNTIME_EXECUTION_ENABLED`, nome a decidir) com imagem fixada; I01–I04, I11–I20 no ambiente real.
5. Revisão de segurança independente + aceite humano (portão).
6. Liberação gradual (S20) começando pelos agentes somente leitura, sem modelo (ferramentas determinísticas) — depois, com Z9, modelo local.
7. Tela de revisão e aplicação (LOCAL); I29.
8. Revisões independentes de código e segurança; documentação.

## 16. Critérios de aceite da 5B

- Nenhuma execução sem aprovação humana válida, de uso único, vinculada ao plano.
- Nenhum acesso do contêiner a rede, `.git`, repositório original, segredos ou host (I01–I13 aprovados).
- Todo resultado é um changeset validado; nada é aplicado sem ação humana; nada de commit/push automático.
- Permission Engine consultado em toda ação, com listas corrigidas; nenhum agente amplia o próprio escopo.
- Cancelamento, limites e reinício sem estado parcial nem reexecução (I14–I20).
- Nenhum conteúdo em eventos, logs, status ou snapshot público.
- Regressão dos Blocos 1–4 e da 5A verde; revisão humana registrada.

## 17. Riscos abertos

| Risco | Situação |
|---|---|
| Fuga de contêiner ou falha do motor | Mitigado por perfil mínimo e atualização; não eliminável; aceitação humana necessária |
| Comportamento no Windows/VM diferente do esperado | [HIP] até I01–I30 |
| Prompt injection no conteúdo do workspace | Mitigado por ausência de rede, ferramentas fechadas, validação do changeset e revisão humana; não eliminável |
| Changeset malicioso aparentemente legítimo | Revisão humana obrigatória; agentes revisores ajudam, não aprovam |
| R-05 com novas rotas de aprovação | Reavaliar junto com as rotas da 5A |
| Custo e dados com provedores | Bloqueado até Z9 e R-02 |
~~~~
