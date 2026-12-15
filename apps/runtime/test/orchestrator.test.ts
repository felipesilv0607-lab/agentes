/**
 * Agregador: executa e verifica tipos dos testes de `packages/orchestrator`
 * pelo `npm test` e pelo `npm run typecheck` do runtime, que o CI já roda.
 * Remover quando o workflow listar os testes do orquestrador diretamente
 * (mudança de `.github/workflows/deploy.yml` depende de autorização).
 */

import "../../../packages/orchestrator/test/matrix.test.ts";
import "../../../packages/orchestrator/test/properties.test.ts";
