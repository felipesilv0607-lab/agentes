> **Estado: PROPOSTA, NÃO APLICADA.** Mudança de contrato HTTP. Aplicar exige a decisão do
> responsável (Felipe). Patch versionado: `docs/propostas/contrato-404-tarefa.patch`
> (`git apply --check` rc=0 sobre `feat/block-5b-pendencias` em `87cfbb8`, 2026-12-23; regenerado depois da revisão independente feita por IA).

# Proposta: preparar execução de tarefa inexistente responde 404 `task-not-found`, não 409

Análise e patch feitos por IA (Claude). Não é revisão humana.

## 1. Problema

`POST /api/conversations/:cid/tasks/:tid/executions` responde **409 `task-not-planned`** quando a
conversa ou a tarefa **não existe**. É o mesmo código de uma tarefa que existe mas foi cancelada ou
alterada. O "Bug 2" da revisão de backend do Adendo 4 apontou essa resposta.

Mecanismo, conferido no código:

1. Em `apps/runtime/src/app.ts`, o `taskInfo` do Coordinator chama `chatService.getTask` e
   `getPlan`, mas envolve as duas chamadas num `try { … } catch { return null; }` que engole **qualquer** erro.
2. Esse erro pode ser o 404 do chat (`conversation-not-found`, `task-not-found`, ID fora do
   formato), mas também o 503 do armazenamento (`storage-inconsistent`, journal indisponível).
3. Em `apps/runtime/src/execution/coordinator.ts`, `prepare` trata `null` igual a "não planejada":
   `if (info === null || info.state !== "planned") throw new ExecutionError("task-not-planned")`, que vira 409.

Consequências:

- O cliente não distingue "a tarefa sumiu" de "o plano mudou". A mensagem do painel ("O plano não
  está mais ativo…") é imprecisa para uma tarefa removida.
- O contrato fica incoerente com o próprio chat: `GET /api/conversations/:cid/tasks/:tid`
  responde 404 para a mesma tarefa.
- Não há impacto de segurança. Os dois casos são fail-closed e nada é preparado. A existência da
  tarefa também já é revelada pelo `GET` do chat, com o mesmo token.

## 2. Alternativas

| # | Alternativa | Prós | Contras |
|---|---|---|---|
| A | **Novo código `task-not-found` (404)** só em `prepare`; `taskInfo` devolve `null` só para o 404 do chat (**recomendada**) | Fica coerente com o chat. O código novo é distinto do `not-found` da *execução*, que o painel traduz como "Execução não encontrada". As outras três chamadas de `taskInfo` (passo do laço, aprovação, `taskChanged`) não mudam de comportamento. | Muda o contrato. O cliente que não conhecer o código cai no texto genérico. |
| B | Reusar `not-found` (404) | Nenhum código novo | O painel diria "Execução não encontrada" para uma tarefa ausente. A ambiguidade apenas troca de lugar. |
| C | Manter 409 e documentar | Nenhuma mudança | Mantém a incoerência e a mensagem imprecisa. |

## 3. O que o patch muda

- `coordinator.ts` ganha o código `task-not-found` → 404. Em `prepare`, `null` passa a gerar
  `task-not-found`, e uma tarefa que existe fora de `planned` continua gerando `task-not-planned` (409).
  O comentário de `taskInfo` fixa o significado de `null` ("não existe").
- `app.ts` faz o `taskInfo` devolver `null` **só** para `ChatError` com status 404. Qualquer outra
  falha, como armazenamento indisponível ou inconsistente, devolve uma tarefa com estado
  `"unavailable"`, sem agentes e sem hash. Isso continua **fail-closed** exatamente como hoje:
  `prepare` responde 409, e a aprovação e o passo do laço cancelam.
- No dashboard, `RuntimeExecutionClient.ts` ganha a mensagem "Conversa ou tarefa não encontrada no
  runtime (pode ter sido removida). Nada foi preparado.", e um teste confere esse texto com o status real (404).
- `docs/operacao-runbook.md` ganha uma linha 404 `task-not-found` na tabela de respostas.
- Testes:
  - unitário do Coordinator: tarefa inexistente gera `task-not-found:404`, e a cancelada continua `task-not-planned:409`;
  - HTTP real: conversa inexistente, tarefa inexistente e ID fora do formato geram 404 com `error: "task-not-found"`.

Nada muda no portão da S20, na aprovação (423 continua antes de tudo), nos tokens ou no `ExecutionDto`.

## 4. Evidências (locais, sobre o patch aplicado num branch temporário, 2026-12-23)

- Runtime `npm test`: 339 testes, 338 passaram, 1 pulado, 0 falhas. Typecheck rc 0.
- Dashboard `npm test`: 87/87. `typecheck` e `typecheck:test` rc 0. `lint` rc 0.
- Mutação:
  - Coordinator voltando a 409 → 2 falhas (morto).
  - `app.ts` sem distinguir o 404 → 1 falha (morto).
- **Não testado:** o ramo `"unavailable"` (falha de armazenamento dentro do `taskInfo`) não tem
  teste próprio. O comportamento dele é o mesmo de hoje (409), mas a cobertura é recomendada antes de aplicar.
- O CI remoto **não** rodou este patch (ele não foi aplicado nem enviado).

## 5. Riscos e mitigação

- **Cliente antigo:** o código desconhecido cai no texto genérico "O runtime local recusou o
  pedido.". Mitigação: o dashboard e o runtime vão juntos no mesmo patch.
- **Mascarar falha de armazenamento:** continua como hoje (409), e o patch não piora esse ponto. Uma
  proposta futura pode propagar o 503 do armazenamento, mas isso muda mais o contrato e fica fora deste escopo.

## 6. Decisão necessária

Aceitar ou recusar a alternativa A. Se ela for aceita, rodar `git apply docs/propostas/contrato-404-tarefa.patch` em
`feat/block-5b`, repetir a suíte completa e o CI, e registrar no plano §0.
