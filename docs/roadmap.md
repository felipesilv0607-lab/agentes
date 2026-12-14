# Roadmap — estado real (2026-12-14)

Legenda: **Implementado e testado** = código com testes automatizados executados; o local de execução é indicado. **CI remoto** = executado no GitHub Actions. **Bloqueado** = depende de decisão ou correção ainda não aprovada.

| Item | Estado | Evidência / dependência |
|---|---|---|
| Bloco 1 — catálogo neutro, adaptadores, contratos | Implementado e testado (local e CI remoto, run `45249410602`) | ADR 0001 |
| Bloco 2 — runtime REST/SSE local, Event Store, Permission Engine (só decide) | Implementado e testado (local e CI remoto) | ADR 0001; auditoria humana R-01…R-06 |
| R-04 — `__proto__` em eventos | **Corrigido** e testado localmente (`1ff6b4f`) e no CI remoto após a integração dos Blocos 1–4 (run `49417035013`, testes de `scripts/` 122/122) | `docs/observability-contracts.md` |
| A-B6 — reentrega idêntica com o Event Store cheio | **Corrigido** e testado localmente (`53fdba7`, ajustes da revisão em `1fca17b`) e no CI remoto (runs `49414018188` e `49417035013`) | ADR 0001, linha A-B6 |
| Event Store — F2 (teste contra `register` no caminho cheio), F5 (`maxEvents` validado) e ajustes C1–C4 da revisão | Implementado (`e4b9a6f`) e testado localmente, com testes de mutação, e no CI remoto (runs `49414018188` e `49417035013`); revisões do mesmo modelo, sem aceite humano | ADR 0001, linhas A-B6 F5 e A-B6 F2 |
| Dependência `cross-spawn` do dashboard (via `@react-three/drei` → `cross-env`) | **Corrigida** em `0104cd3`: 7.0.6 → 7.1.2, só no `apps/dashboard/package-lock.json`. Resolve GHSA-ghv9-86vm-4v8m (crítico), GHSA-m6qr-m48x-3xhh (alto) e GHSA-w3gc-668g-rf8f (alto), publicados em 2026-12-01/04, que fizeram o `npm audit` falhar na run `49409891705` (`e4b9a6f`). `npm audit`: 0 vulnerabilidades (local e CI remoto) | `apps/dashboard/package-lock.json` |
| Bloco 3 — Model Gateway (Ollama, OpenAI, Anthropic) | Implementado e testado localmente com provedores simulados e no CI remoto (run `49417035013`); desativado por padrão; sem rota HTTP; sem chamador | `docs/model-gateway.md`; nenhuma chamada real feita |
| Observabilidade — `GET /api/status` | Implementado e testado localmente e no CI remoto (run `49417035013`) | `apps/runtime/test/status.test.ts` |
| Bloco 4 — `RuntimeAgentProvider`, SSE por fetch com reconexão, painel de saúde, eventos reais, fonte visível | Implementado e testado localmente (unitário + integração com runtime real) e no CI remoto (run `49417035013`) | `apps/dashboard/test/` |
| Publisher (ensaio, cópia com confirmação) | Implementado e testado localmente e no CI remoto (run `49417035013`, 24/24) | `apps/publisher/test/`, `docs/public-snapshots.md` |
| Contratos de status e snapshot público | Implementados e testados localmente e no CI remoto (run `49417035013`) | `scripts/observability-contracts.test.mjs` |
| Integração dos Blocos 1–4 | PR #2 (`feat/blocks-3-4` → `feat/runtime-blocks-1-2`) integrada em 2026-12-14 pelo merge commit `94add72` (pais `0104cd3` e `1388270`; sem squash e sem rebase). Árvore idêntica à simulada antes do merge. PR #1 (`feat/runtime-blocks-1-2` → `main`) aberta, com CI verde e **sem revisão humana**; `main` ainda sem os Blocos 1–4 e **sem proteção** | PRs #1 e #2 |
| Revisões independentes (mesmo modelo; não substituem revisão humana) | 2 rodadas × 2 revisores. 1ª rodada: sem crítico/alto. 2ª rodada: 1 **alto** (contorno da guarda do proxy, que reabriu S-01/S-02) e 2 médios — **corrigidos com testes**; abertos só informativos (ADR 0002) | `docs/architecture/adr-0002-observabilidade-e-publicacao.md` |
| CI com os novos testes e verificação de bundle | **Executado no CI remoto** (PR #1, evento `pull_request`, Ubuntu). Run `49414018188` (`0104cd3`, Blocos 1–2 + A-B6, antes da integração): `verify-and-build` e `scope-checker-tests` com sucesso; `scripts/` 111/111, runtime 77/77, verificador de escopo 59/59, `npm audit` 0. Run `49417035013` (`94add72`, Blocos 1–4 integrados): `verify-and-build` (passos 1–19) e `scope-checker-tests` com sucesso; `scripts/` 122/122 (0 ignorados, inclusive os 2 testes de link simbólico de arquivo, ignorados só no Windows local), runtime 103/103, Publisher 24/24, dashboard 35/35, verificador de escopo 59/59, `npm audit` 0, build, CSP, check-bundle DEMO e build PUBLICADO. Nas duas, `deploy` e envio do artefato do Pages ignorados; nada publicado | `.github/workflows/deploy.yml` |
| Verificação visual da interface no navegador | Feita **pelo implementador** em Edge headless (DEMO, LOCAL e PUBLICADO; desktop, tablet e celular); 6 defeitos encontrados e corrigidos com testes. **Inspeção humana em navegador comum pendente** | ADR 0002, "Inspeção visual" |
| Revisão humana e merge da PR #1 na `main`; proteção da `main` (exigir PR e checks verdes, bloquear force-push e exclusão; política de aprovação com um único colaborador) | **Pendente (decisão/ação humana)**; nada aplicado no GitHub | PR #1 |
| Repositório público de dados + Pages | **Pendente (decisão/ação humana)** | `docs/public-snapshots.md`, seção 3 |
| Site do Pages em modo PUBLICADO | **Pendente**: depende do repositório de dados | — |
| Primeira publicação de snapshot real | **Pendente (ação humana)** | — |
| Chamada real a provedores de modelo | **Pendente (decisão humana; custo)** | `npm run model:smoke` |
| A-M3 — listas do Permission Engine | **Adiado por decisão humana; não corrigido** | ADR 0001 |
| R-01, R-02, R-03 — governança, leitura e caminhos | **Abertos**; bloqueiam envio de conteúdo do repositório a provedores e qualquer executor | auditoria humana |
| R-05 — esgotamento de conexões locais | Aberto (baixo); impacto não aumentado pela nova arquitetura | ADR 0001, seção dos Blocos 3 e 4 |
| R-06 — TOCTOU/hardlink no carregador do catálogo | Aberto (baixo); impacto não aumentado | idem |
| Bloco 5A — conversas, mensagens, planejamento e orquestração determinística | **Especificado, não iniciado**: ADR 0003 (rev. 6) é proposta; D1–D8 e Q1–Q4 registradas; pendências humanas H1–H6 | `docs/architecture/adr-0003-bloco-5-chat-orquestrador.md` |
| Bloco 5B — aprovação e execução de tarefas e ferramentas | **Bloqueado** por A-M3, R-01, R-02, R-03, isolamento e autorização por tarefa; exige ADR própria | ADR 0003, seção 12.4 |
| Bloco 6 — Docker, isolamento, coleta e aprovação | Não iniciado; Docker desativado | — |
| Bloco 7 — PostgreSQL, VPS | Não iniciado | — |
| Cena 3D com os nove agentes | Implementada e testada localmente (uma estação por agente, `apps/dashboard/test/officeLayout.test.ts`); verificada pelo implementador em navegador headless; **inspeção humana pendente** | ADR 0002, "Inspeção visual" |
