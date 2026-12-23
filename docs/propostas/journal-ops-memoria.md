> **Atualização de 2026-12-23 (plano §0.6):** a alternativa **A foi implementada** (`5eb6088`, `takeOps()`), sem mudar formato nem arquitetura. C e D continuam pendentes de decisão. O texto abaixo é preservado como a proposta original.
>
> **Estado original: PROPOSTA, NÃO IMPLEMENTADA.** A persistência (Bloco 7) segue a ADR 0007, que continua
> **proposta**, e a retenção e a compactação dependem de decisão humana. Nada aqui foi alterado no código.

# Proposta B4: operações do journal retidas em memória

Análise feita por IA (Claude), em 2026-12-23. Não é revisão humana.

## 1. Estado atual (conferido no código)

- `openJournal` (`apps/runtime/src/storage/journal.ts`) lê a cadeia **inteira** na abertura
  (`readChain`). Ela confere o hash encadeado linha a linha, faz o parse de cada payload e guarda
  todas as operações em `journal.ops`, um array congelado e exposto pela interface `Journal`.
- `app.ts` usa esse array **uma vez**, em `reduceJournal(journal.ops)`, para reconstruir eventos,
  conversas, mensagens, tarefas e idempotência. Depois disso a referência continua viva no objeto
  `journal`, que dura todo o processo.
- `reduceJournal` aplica "última escrita vence" em conversas, tarefas e idempotência. As versões
  **superadas** dessas entidades não entram no estado reduzido, mas continuam em `journal.ops`.
- As gravações são síncronas, uma linha por unidade publicada, dentro de `BEGIN IMMEDIATE … COMMIT`
  com `synchronous = FULL` e WAL. Uma falha gera ROLLBACK e a Unit of Work restaura a memória (503).

## 2. Riscos

| Risco | Avaliação |
|---|---|
| **Perda de dados** | **Sem `AGENTES_RUNTIME_DATA_DIR` (padrão):** não há journal (`app.ts` usa `journal = null`), e um reinício perde conversas, tarefas e eventos por desenho. **Com o journal: baixo.** Cada unidade é gravada e confirmada (`synchronous = FULL`) antes de a memória ficar visível. `journal.ops` é só uma cópia de leitura da abertura, e perdê-la não perde nada. |
| **Memória** (o B4 propriamente dito) | **Médio, para uso longo.** A cópia retida cresce com o **histórico inteiro**, não com o estado vivo: cada atualização de tarefa ou conversa e cada chave de idempotência, mesmo expirada, fica para sempre. Ela não é liberada depois da inicialização. Não há limite. |
| **Tempo de inicialização** | **Médio, para uso longo.** A abertura é O(histórico): hash, parse e reprodução de todas as linhas. Sem compactação, o tempo cresce indefinidamente. |
| **Recuperação** | Correta hoje: a cadeia é conferida e um defeito impede a inicialização (fail-closed). Um banco grande só piora o tempo. |
| **Auditoria** | A cadeia com hash é a trilha de auditoria do chat, e compactar exige preservar essa propriedade (ver alternativa C). **Execuções do 5B não estão no journal** (vivem só em memória, ADR 0007 pendente). Depois de um reinício, a trilha de aprovação e cancelamento de execuções se perde, e só sobram os eventos SSE já emitidos. É uma lacuna de auditoria conhecida, e hoje é aceitável porque a S20 está fechada (nenhuma execução real). |

## 3. Alternativas

| # | Alternativa | Compatível com as ADRs? | Comentário |
|---|---|---|---|
| A | **Liberar a cópia após a inicialização.** Por exemplo, `journal.takeOps()` devolve e esvazia uma única vez, ou `openJournal` devolve as operações fora do objeto de vida longa. | Sim: não muda formato, cadeia, gravação nem semântica. | Resolve a **memória** retida. Não resolve o tempo de inicialização. É uma alteração pequena com teste direto: o objeto `journal` não mantém operações depois do `reduce`. **Recomendada como primeiro passo.** |
| B | **Reduzir em fluxo**: `readChain` entrega as operações a um redutor incremental, sem materializar o array. | Sim. | Evita materializar todas as operações parseadas de uma vez. As linhas já são lidas por iterador, mas as operações parseadas vão todas para o array. As versões superadas poderiam ser descartadas durante a leitura. Muda mais código de inicialização. Recomendada depois de A, se o pico importar. |
| C | **Instantâneo e compactação**: a linha de instantâneo assina o estado reduzido e a cabeça anterior, e as linhas antigas vão para um arquivo morto. | **Depende de decisão humana** (retenção e compactação, plano §7). Também exige mudar os gatilhos que recusam DELETE, ou fazer a compactação offline num banco novo. | Resolve memória e tempo de forma definitiva. Precisa preservar a verificabilidade: a cabeça anterior assinada no instantâneo e o manifesto do backup. Recomendação já registrada: compactação **offline**. |
| D | **Persistir execuções** (5B) no journal | **Exige aceite da ADR 0007** (e entra no desenho do Coordinator). | Fecha a lacuna de auditoria das execuções. Só faz sentido junto com a decisão da S20 e da ADR 0007. |

## 4. Recomendação

1. **A**, quando houver autorização para mexer no journal. É pequena e não muda a arquitetura, mas
   o journal pertence ao Bloco 7 (ADR 0007 proposta). Por isso **não foi implementada** sem confirmação.
   Teste sugerido: depois da inicialização, `journal` não expõe operações, e uma segunda leitura
   devolve vazio ou lança erro. A reabertura do mesmo diretório reproduz o mesmo estado.
2. **C**, depois da decisão de retenção, como ferramenta offline da CLI de armazenamento (`storage`),
   com backup e verificação antes e depois.
3. **D**, só junto com a ADR 0007 e antes de qualquer abertura da S20, porque a auditoria de
   execuções reais não pode depender da memória.

## 5. Decisões necessárias

- Autorizar A (mudança local no journal, sem mudar formato).
- Retenção e compactação (C), que já constam como pendentes no plano §7.
- ADR 0007 (D).
