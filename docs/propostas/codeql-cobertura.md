# Proposta: cobertura do CodeQL na PR #3

Data: 2026-12-28. Estado: **PROPOSTO**. Nada em `.github/**` foi alterado.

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

Não é efeito de configuração: o job usa `security-extended` para JavaScript/TypeScript, sem filtro de caminhos. **Hipótese, não comprovada:** a API omite o `patch` por causa de um limite de tamanho da comparação.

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

O check "CodeQL" da PR #3 **não** cobre esses 74 arquivos. Se ficasse verde, isso não provaria a ausência de alertas neles. A 5A nunca teve análise completa da branch.

## Opções

1. **Análise completa da `feat/block-5a` por disparo manual do workflow** (recomendada). Não muda `.github/**`. Exige o push dos commits e a sua autorização. Repetir a cada novo SHA a revisar.
2. **Rodar a análise completa também em push para `feat/**`.** Automático, mas altera `.github/**` e gasta mais minutos de CI.
3. **Dividir a PR #3.** Reduz o diff, mas desfaz a sequência já revisada. Não recomendada.

**Aceitação:** análise completa registrada no SHA revisado da 5A, com cada alerta alto corrigido ou dispensado por decisão humana.
