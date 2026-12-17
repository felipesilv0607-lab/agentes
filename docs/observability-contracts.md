# Contratos de observabilidade (versão 1.0)

Implementação e validadores: `packages/contracts/src/status.ts`, `packages/contracts/src/publicSnapshot.ts`, `packages/contracts/src/api.ts` (`parseEventsPage`) e `packages/contracts/src/strict.ts`. Testes: `scripts/observability-contracts.test.mjs`.

Regras comuns: chaves exatas (nenhuma a mais, nenhuma a menos; `__proto__` próprio é recusado), inteiros não negativos, timestamps RFC 3339 em UTC (`Z`) sem frações. O produtor valida antes de enviar; o consumidor valida antes de usar.

## `GET /api/status` — `RuntimeStatusDto`

Rota autenticada (Bearer), somente local. Exemplo real (runtime recém-iniciado):

```json
{
  "schemaVersion": "1.0",
  "runtime": { "version": "0.2.0", "apiSchemaVersion": "1.0", "eventSchemaVersion": "1.0", "startedAt": "2026-11-24T13:20:22Z", "now": "2026-11-24T13:21:05Z", "uptimeSeconds": 43 },
  "agents": { "total": 9, "byStatus": { "working": 0, "thinking": 0, "waiting": 0, "paused": 0, "resting": 9, "completed": 0, "error": 0 } },
  "events": { "stored": 0, "capacity": 10000, "maxEventBytes": 65536 },
  "streams": { "active": 0, "max": 16 },
  "connections": { "open": 1, "max": 128 },
  "rejected": { "unauthorized": 0, "hostNotAllowed": 0, "originNotAllowed": 0, "tooManyStreams": 0 },
  "security": { "bind": "loopback", "authentication": "bearer-token", "agentExecution": "disabled", "executors": "not-implemented", "isolation": "disabled", "docker": "not-implemented", "permissionEngine": "decides-only", "control": "read-only-api" },
  "modelGateway": { "enabled": false, "httpRoute": "none", "providers": [ { "id": "ollama", "configured": false, "model": null }, { "id": "openai", "configured": false, "model": null }, { "id": "anthropic", "configured": false, "model": null } ], "calls": { "total": 0, "failed": 0 } }
}
```

- `security` tem valores fixos nesta versão; uma postura diferente exige nova versão do contrato.
- `rejected` existe só no status local e nunca entra no snapshot público.
- Nunca presentes: caminhos, hostname, PID, porta, token, chaves, variáveis de ambiente.

## `GET /api/events` — `EventsPageDto`

`{ "total": n, "events": [ { "sequence", "recordedAt", "status": "accepted|pending", "event": <envelope> } ] }`, até 500 itens, sequências crescentes, cada envelope validado por `validateEventEnvelope`. Paginação: `?after=<sequência>&limit=<1..500>`.

## Snapshot público — `PublicSnapshotDto`

Arquivo `latest.json` (e cópia histórica em `snapshots/AAAA/MM/AAAAMMDDTHHMMSSZ.json`), no máximo 64 KiB.

| Campo | Conteúdo | Regra |
|---|---|---|
| `schemaVersion`, `kind` | `"1.0"`, `"agentes.public-snapshot"` | fixos |
| `publishedAt` | instante da publicação | UTC, arredondado para baixo a 5 min |
| `source` | `{ type: "runtime", collector: "agentes-publisher", collectorVersion }` | identifica a origem real |
| `runtime` | `{ stateAtPublish: "online", version, apiSchemaVersion, uptimeBand }` | faixa: `<1h`, `1-6h`, `6-24h`, `1-7d`, `>7d` |
| `security` | postura fixa + `modelGateway: "enabled" \| "disabled"` | sem provedores nem modelos |
| `agents` | exatamente os nove do catálogo, na ordem do catálogo: `{ id, status, lastActivityAt }` | `lastActivityAt` arredondado ao minuto ou `null` |
| `events` | `{ total, byType (7 tipos), recent (≤ 50) }` | `recent`: `{ type, occurredAt (minuto), agentId (catálogo ou null) }`; soma por tipo = total |

Não existe lugar no contrato para: `currentTask`, prompts, payloads, IDs de eventos/tarefas, `correlation_id`, `trace_id`, instruções, `writeScope`, caminhos, hostname, PID, porta, tokens, credenciais, e-mails, contadores de recusa.

## Índice de publicações — `PublicSnapshotIndexDto`

`index.json`, no máximo 256 KiB e 200 entradas, da mais recente para a mais antiga:

```json
{
  "schemaVersion": "1.0",
  "kind": "agentes.public-snapshot-index",
  "updatedAt": "2026-11-24T13:20:00Z",
  "latest": "snapshots/2026/11/20261124T132000Z.json",
  "entries": [ { "publishedAt": "2026-11-24T13:20:00Z", "path": "snapshots/2026/11/20261124T132000Z.json", "sha256": "<64 hex>", "agentsByStatus": { "...": 0 }, "eventsTotal": 0 } ]
}
```

`path` é derivado de `publishedAt` (não aceita outro caminho), `latest` é a primeira entrada e o `sha256` é o do arquivo do snapshot.

## Correção R-04 (integridade de eventos)

`cloneJson` (`packages/contracts/src/versionTracker.ts`) passou a definir chaves com `Object.defineProperty`. Antes, a chave `"__proto__"` vinda de JSON trocava o protótipo da cópia em vez de virar dado: o evento gravado diferia do validado e uma reentrega idêntica era rejeitada como conflito. Testes de regressão: `scripts/observability-contracts.test.mjs` e `apps/runtime/test/eventStore.test.ts`.

## Status 2.0 e eventos de chat (Bloco 5A, ADR 0003)

Só com `AGENTES_RUNTIME_CHAT_ENABLED=true`; desligado, o runtime continua emitindo o status 1.0 acima, sem nenhuma mudança.

- `GET /api/status` → `RuntimeStatusV2Dto` (`schemaVersion: "2.0"`): os mesmos campos do 1.0, mais `rejected.writeForbidden` e `rejected.rateLimited`, `security.control: "planning-write-api"` (postura fixa `SECURITY_POSTURE_V2`) e o bloco `chat` (`mode: "normal" | "fail-closed"` e capacidades de conversas, bytes de texto e chaves de idempotência). Nunca contém texto, títulos nem IDs de conversa.
- O dashboard LOCAL aceita 1.0 e 2.0 (`parseLocalRuntimeStatus`); o Publisher aceita **só** 1.0 e falha fechado com 2.0 ou com qualquer evento de planejamento (ADR 0003, seção 12.2). O snapshot público e o `SECURITY_POSTURE` 1.0 não mudam.
- Stream SSE: `chat.message` e `task.updated` (DTOs do contrato de chat 1.0, `packages/contracts/src/chat.ts`) chegam **só** a streams abertos com o token de escrita, depois da publicação integral; o stream com o token de leitura nunca os recebe. O dashboard valida cada evento pelo contrato e ignora os inválidos.
