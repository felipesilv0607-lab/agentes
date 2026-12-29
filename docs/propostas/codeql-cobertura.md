# Proposta: cobertura do CodeQL na PR #3

Data: 2026-12-28. Estado: **opção 1 aplicada em 2026-12-29** no commit `a29ae92` (execução `52536663930`, análise `2507767902`, 5 alertas). Nada em `.github/**` foi alterado.

## Causa (comprovada)

Em pull request, o CodeQL só relata alertas nas linhas do diff. Ele obtém essas linhas pela API de comparação do GitHub, e a resposta para a PR #3 vem incompleta.

| Evidência | Valor |
|---|---|
| Arquivos em `compare/main...feat/block-5a` | 242 |
| Arquivos com `patch` na mesma resposta | 119 |
| Log do job CodeQL `161723208342` | "Persisted 310 diff range(s) across 119 file(s)" |
| Análise da PR #3 (`2499709545`, merge `5cb1e34`) | 2 resultados: alertas 3 e 11 |
| Análise completa da branch 5B (`2499709123`, `457dbec`) | 8 resultados: alertas 3 e 5 a 11 |

`journal.ts` e `agent-scope-check.mjs` estão entre os 123 arquivos sem `patch`, embora sejam idênticos nas duas branches (em `457dbec`) e não existam na `main`. Por isso os alertas 5, 6 e 7 só apareceram na análise da 5B.

Não é efeito de configuração: o job usa `security-extended` para JavaScript/TypeScript, sem filtro de caminhos.

**A omissão vem do limite de tamanho da comparação.** O GitHub documenta [20.000 linhas ou 1 MB por diff](https://docs.github.com/en/enterprise-server@3.21/repositories/creating-and-managing-repositories/repository-limits), e as contas fecham em duas comparações diferentes:

| Comparação | Acumulado até o corte | Primeiro arquivo omitido | Com ele, passaria de |
|---|---|---|---|
| `main...feat/block-5a` | 119 arquivos, 19.784 linhas | `dockerRunner.ts`, 482 linhas | 20.000 linhas (20.266) |
| `feat/runtime-blocks-1-2...feat/block-5a` | 107 arquivos, 1.021.379 bytes | `adr-0005-governanca-unificada.md`, 53.029 bytes | 1 MB (1.074.408 bytes) |
| `feat/block-5a...feat/block-5b` | 102 arquivos, sem corte | nenhum | — |

A partir do corte, todos os arquivos seguintes vêm sem `patch`.

## Arquivos omitidos

Dos 123, 74 são código:

| Local | Arquivos |
|---|---|
| `apps/runtime/src` (raiz, sandbox, state, storage, tasks, workspace) | 13 |
| `apps/runtime/test` | 24 |
| `packages/contracts/src` | 10 |
| `packages/orchestrator` (`src` e `test`) | 11 |
| `packages/agent-catalog/src` | 3 |
| `scripts` | 13 |

## Impacto

O check "CodeQL" da PR #3 **não** cobre esses 74 arquivos. Se ficasse verde, isso não provaria a ausência de alertas neles. Até 2026-12-29, a 5A não tinha análise completa da branch.

**Integrar a PR #1 antes não resolve:** a comparação restante ainda omite 54 dos 161 arquivos.

## Opções

1. **Análise completa da `feat/block-5a` por disparo manual do workflow** (recomendada). Não muda `.github/**`. Depois do push autorizado: `gh workflow run deploy.yml --ref feat/block-5a`. O `deploy` não roda fora da `main`. Repetir a cada novo SHA a revisar.
2. **Rodar a análise completa também em push para `feat/**`.** Automático, mas altera `.github/**` e gasta mais minutos de CI.
3. **Dividir a PR #3.** Reduz o diff, mas desfaz a sequência já revisada. Não recomendada.

**Aceitação:** análise completa registrada no SHA revisado da 5A, com cada alerta alto corrigido ou dispensado por decisão humana.
