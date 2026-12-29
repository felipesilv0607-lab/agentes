# Bloco 5B — dossiê de preparação para decisão (2026-12-23)

**Atualização de 2026-12-23 (noite):** a ADR 0004 rev. 2 foi **ACEITA** pelo responsável, com a S20 atrás de portão próprio (ADR 0004, seção R11). Este dossiê fica como registro da preparação; o estado da implementação está em `docs/plano-conclusao.md` §0.2.

**Natureza (texto original, preservado):** preparação técnica redigida pelo mesmo modelo que implementou o código. **Não aceita a ADR 0004, não autoriza implementação e não habilita execução.** A ADR 0004 rev. 2 (branch local `docs/adr-0004-rev2`) continua **proposta**; Z1 (aceite) e Z20 (autorização por etapa) são decisões humanas. Este dossiê consolida o que já está decidido como diretriz (Z13–Z24), o que já existe no código e o que falta, para que a decisão possa ser tomada sem retrabalho.

Contrato executável correspondente (puro, **sem consumidor**): `packages/contracts/src/execution.ts`, testado por `scripts/execution-contract.test.mjs` (6 testes, inclusive um que falha se qualquer arquivo de `apps/` o importar).

## 1. Recomendação sobre a ADR 0004

**Recomendação técnica: aceitar a ADR 0004 rev. 2 como arquitetura de referência (Z1), mantendo a S20 (execução real) atrás de portão próprio, depois do aceite das ADRs 0005 e 0006.**

| Alternativa | Consequência | Risco |
|---|---|---|
| **A. Aceitar a rev. 2 (recomendado)** | Destrava os passos 2–5 da R7, todos com execução **desligada** | Baixo enquanto a S20 não for liberada; a execução real continua exigindo SR-1–SR-13 e o portão SR-8 (revisão humana) |
| B. Aceitar com emendas | Mesmo efeito de A, depois de reescrever partes (ex.: Z15 permitindo comandos) | Atrasa; emendas que ampliem execução reabrem S16/I28 |
| C. Não aceitar agora | O produto fica sem execução de agentes: os nove agentes só planejam | Nenhum risco novo; a funcionalidade central do produto continua ausente |
| D. Rejeitar e trocar o modelo de isolamento (VM, Podman) | Refazer ADR 0006 e I01–I29 | Alto custo; nenhuma evidência de ganho de segurança proporcional |

Pré-condições já atendidas desde a rev. 2: Vite 6.4.6; M3 e P1 verificados no CI remoto; Publisher recusa todo o espaço `agentes:` (SR-6); RV-B-M1 (tar de entrada em memória); RV-B-M2 c/d (limites e concessões); RV-B-L2/L3; Yama conferido pelo PID 1; RV-B-I3 (instância e execução rotuladas); limites do Approval Service (uma aprovação por tarefa, capacidade, expiração).

Ainda pendentes antes de reapresentar: aceite das ADRs 0005 (G1) e 0006; G5 (matriz de leitura), Z5, L6; RV-B-M2 a/b (hash com imagem, comandos e orçamento; `runInSandbox` exigindo aprovação consumida) — o contrato de vínculo já está escrito (seção 4).

## 2. Arquitetura do Execution Coordinator (R7, passo 4)

```text
 processo principal do runtime (tokens, Permission Engine, Event Store)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ rota de aprovação (SR-1, flag desligada) ─► Approval Service (consome 1x) │
 │                                              │ vínculo = hash(Z21)         │
 │ Execution Coordinator                        ▼                            │
 │   fila de tamanho 1 (S14) ─► estado (contrato) ─► eventos só metadados    │
 │        │                                                                  │
 │        ├─ workspace descartável: objetos Git em memória → diretório Z24   │
 │        ├─ processo filho do laço (Z19): ambiente = CHILD_ENV_ALLOWLIST    │
 │        │     ▲ ParentToChild           │ ChildToParent (parseChildMessage) │
 │        │     └───────── IPC (stdin/stdout, JSON por linha, ≤64 KiB) ──────┘
 │        │        cada tool-request ─► orçamento (chargeBudget) ─► evaluate (SR-2)
 │        │                               ─► ferramenta de arquivo (SR-9..SR-11)
 │        └─ validação: changeset pelo tar (ADR 0006) ─► patch p/ aplicação manual (Z13)
 └──────────────────────────────────────────────────────────────────────────┘
```

Responsabilidades: o Coordinator é o **único** dono do estado de uma execução; o filho só pede; o Permission Engine decide toda ação; o Approval Service é a única fonte de autorização; nada escreve no repositório da pessoa.

## 3. Ciclo de vida e máquina de estados

Estados e transições exatamente como em `EXECUTION_STATES`/`canTransition`:

`awaiting-approval → queued → preparing → running → validating → completed`, com `cancelled` a partir de qualquer estado ativo, `failed` a partir de `queued` em diante, `expired` só antes da fila e `budget-exceeded` só durante o laço. Terminais não têm saída. Reinício: todo estado ativo vira `failed` (`runtime-restarted`), sem retomada (SR-5). `running → completed` é proibido: todo resultado passa pela validação.

## 4. Contrato de aprovação e vínculo com a execução exata

- **Campos do hash** (`EXECUTION_BINDING_FIELDS`): tarefa, hash do plano, agente, commit-base, ferramentas, rede (`none`), limites, concessões restritas, **digest da imagem**, **lista exata de comandos** (vazia na v1, Z15) e **orçamento**. Hoje o Approval Service cobre os oito primeiros (RV-B-M2 a).
- **Forma canônica:** chaves ordenadas, campos exatos, números finitos (`canonicalExecutionBinding`); hash = SHA-256.
- **Consumo único:** já implementado (retirada antes de qualquer verificação; tentativa inválida também consome); uma aprovação válida por tarefa; capacidade 64; expiração 15 min.
- **Reutilização para outra tarefa:** impossível por construção — tarefa e agente fazem parte do hash e são conferidos de novo no consumo.
- **Aprovador:** identidade da sessão + código de uso único exibido só no terminal (SR-1, Z22). Até lá, qualquer processo local com o token de escrita aprovaria (risco Z22, aceito só como diretriz).
- **Capacidade como negação de serviço (revisão cruzada B4):** com 64 vagas e identidade autodeclarada, quem alcançar `approve` ocupa todas por 15 min. Requisito da rota: sessão autenticada (SR-1) e cota por aprovador; hoje não há rota nem chamador.
- **Relógio:** validade medida no relógio monotônico (ajuste do relógio do sistema não revive nem encurta aprovações).

## 5. Processo filho e isolamento de tokens (Z19)

- Ambiente: só `PATH`, `SYSTEMROOT`, `WINDIR`, `TEMP`, `TMP`, `LANG` (`childEnvironment`); `NODE_OPTIONS`, tokens, chaves de provedores e o diretório de dados nunca passam (teste).
- Canal: JSON por linha em stdin/stdout, ≤ 64 KiB por mensagem, esquema estrito (`parseChildMessage`): chaves exatas, `callId` próprio, nome de ferramenta restrito, argumentos só texto e limitados, `__proto__` recusado.
- O filho não tem permissão de escrita no workspace (requisito Z19/Z24): toda escrita é pedida ao principal.

## 6. Orçamentos, tempo, chamadas, rodadas

`chargeBudget` cobra **antes** da ação: 30 passos, 60 chamadas de ferramenta, 5 rodadas do sandbox, 30 minutos; tokens do modelo **sem teto definido = nenhum token permitido** até Z9. Relógio que volta ou inválido conta como estouro. Estouro → `budget-exceeded`, sem changeset.

## 7. Cancelamento e falhas

| Evento | Comportamento exigido | Já existe |
|---|---|---|
| Cancelamento pela pessoa | Revoga aprovações da tarefa, derruba o contêiner, encerra o filho, descarta o workspace; estado `cancelled` | `revokeTask`; kill/rm no Sandbox Runner |
| Reinício do runtime | Ativos → `failed`; órfãos parados removidos; workspaces que sobraram removidos sem seguir links (SR-12) | Órfãos parados (RV-B-I3); SR-12 não |
| Filho morre ou manda mensagem inválida | `failed`; nada aplicado | Contrato de mensagens |
| Contêiner: OOM, tempo, saída grande, enquadramento inválido | Estados do Sandbox Runner → `failed` | Sim (I14–I17, RV-B-L2) |
| Validação recusa o changeset | `failed` com o motivo do Validator | Sim (Validator) |
| Disco cheio / journal indisponível | Falha fechada do Event Store e da Unit of Work (Bloco 7) | Sim |

## 8. Plano de testes (antes de qualquer liberação)

1. Contrato (já): `execution-contract.test.mjs`.
2. Unidade do Coordinator com relógio e filho simulados: toda transição válida e inválida; fila 1; cancelamento em cada estado; reinício.
3. Aprovação: hash com os 11 campos (mutação de cada um); consumo concorrente (duas chamadas, uma vence); aprovação de outra tarefa recusada.
4. Processo filho real sem rede: ambiente inspecionado de dentro do filho; mensagens malformadas e gigantes; filho que não responde (tempo-limite).
5. I27 dinâmico: cada `tool-request` passa por `evaluate`; ferramenta fora da lista recusada.
6. I18–I20 com Docker real; I28 (eventos só metadados, Publisher recusa); I29 (patch só do changeset validado, `--check` fora do repositório).
7. Mutação manual de cada proteção; revisão adversarial independente; **revisão humana (SR-8)**.

## 9. Matriz de ameaças do Bloco 5B

| # | Ameaça | Vetor | Controle | Estado |
|---|---|---|---|---|
| T1 | Aprovação reutilizada para outra execução | id antigo, parâmetros trocados | Consumo único + hash com 11 campos + 1 por tarefa | Parcial (8 campos) |
| T2 | Agente aprova a si mesmo | chamada do filho | Aprovação só por rota com sessão + código no terminal; filho sem tokens | Proposto (SR-1, Z22) |
| T3 | Prompt injection leva a ação fora do papel | conteúdo do repositório/saída de ferramenta | `evaluate` em toda ação; lista fechada; saída marcada como não confiável (SR-3) | Proposto |
| T4 | Vazamento de token para o filho ou contêiner | ambiente herdado | `CHILD_ENV_ALLOWLIST`; contêiner só com `HOME` | Contrato + implementado (contêiner) |
| T5 | Escape do workspace no host | link, junction, caixa, 8.3 | SR-9 (módulo único de escrita), coleta só pelo tar | Proposto (SR-9) / implementado (coleta) |
| T6 | Laço infinito / custo | modelo repete chamadas | Orçamentos Z23 cobrados antes | Contrato |
| T7 | Forja de resultado ("testes passaram") | código no workspace | Só código de saída (Z18); revisão humana do patch | Diretriz |
| T8 | Contêiner de outra execução derrubado ou reaproveitado | limpeza de órfãos | Rótulos de instância e execução; só parados removidos | Implementado (RV-B-I3) |
| T9 | Execução duplicada da mesma tarefa | duas aprovações | Uma aprovação válida por tarefa; fila 1 | Implementado (aprovação) |
| T10 | Publicação de dados de execução | evento no Event Store | Publisher recusa todo `agentes:`; eventos só metadados | Implementado (SR-6) |
| T11 | Alteração do repositório da pessoa | aplicação automática | Patch aplicado manualmente (Z13) | Diretriz |
| T12 | Mensagem do filho explora o principal | JSON malicioso, tamanho | `parseChildMessage` estrito, ≤64 KiB | Contrato |

## 10. Divergência de permissões (pendência D do relatório de 2026-12-23)

`agents.json`, os adaptadores gerados e `standards/AI-AGENT-POLICY.md` (linhas 24–25) ainda listam `apps/runtime/src/**` no escopo de escrita de `coordinator` e `developer`. Desde `97e4dc3` (RV-A-L1) a lista de governança cobre todo `apps/runtime/src/**`, e o motor e o verificador **negam** essa escrita (testado em `permissions.test.ts`). O comportamento efetivo é o mais restritivo (falha fechada); só o texto diverge.

| Alternativa | Efeito | Recomendação |
|---|---|---|
| **A. Retirar `apps/runtime/src/**` do `writeScope` dos dois papéis** (catálogo, adaptadores regenerados, política) | Texto = comportamento efetivo; nenhuma mudança operacional (não há executor; o motor já nega) | **Recomendada** |
| B. Manter o texto e anotar "efetivamente negado pela governança" | Sem mudança de arquivos de permissão; leitor precisa cruzar duas listas | Aceitável como transição |
| C. Reabrir caminhos não sensíveis de `apps/runtime/src` | Reverte parte do RV-A-L1 | Não recomendada |

Como G3 foi ratificada com a lista atual, a alternativa A **altera texto de uma decisão ratificada** e exige ciência humana. Efeito sobre os agentes: nenhum hoje; com executor, `developer` e `coordinator` continuariam escrevendo só em `apps/dashboard/src/**`, `apps/runtime/test/**` (menos testes de governança), `README.md` e `docs/**` (menos governança).
