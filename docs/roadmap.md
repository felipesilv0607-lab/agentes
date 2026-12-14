# Roadmap — estado real (2026-11-24)

Legenda: **Implementado e testado** = código com testes automatizados executados; o local de execução é indicado. **CI remoto** = executado no GitHub Actions. **Bloqueado** = depende de decisão ou correção ainda não aprovada.

| Item | Estado | Evidência / dependência |
|---|---|---|
| Bloco 1 — catálogo neutro, adaptadores, contratos | Implementado e testado (local e CI remoto, run `45249410602`) | ADR 0001 |
| Bloco 2 — runtime REST/SSE local, Event Store, Permission Engine (só decide) | Implementado e testado (local e CI remoto) | ADR 0001; auditoria humana R-01…R-06 |
| R-04 — `__proto__` em eventos | **Corrigido** e testado localmente | `docs/observability-contracts.md` |
| Bloco 3 — Model Gateway (Ollama, OpenAI, Anthropic) | Implementado e testado localmente com provedores simulados; desativado por padrão; sem rota HTTP; sem chamador | `docs/model-gateway.md`; nenhuma chamada real feita |
| Observabilidade — `GET /api/status` | Implementado e testado localmente | `apps/runtime/test/status.test.ts` |
| Bloco 4 — `RuntimeAgentProvider`, SSE por fetch com reconexão, painel de saúde, eventos reais, fonte visível | Implementado e testado localmente (unitário + integração com runtime real) | `apps/dashboard/test/` |
| Publisher (ensaio, cópia com confirmação) | Implementado e testado localmente | `apps/publisher/test/`, `docs/public-snapshots.md` |
| Contratos de status e snapshot público | Implementados e testados localmente | `scripts/observability-contracts.test.mjs` |
| Revisões independentes (mesmo modelo; não substituem revisão humana) | 2 rodadas × 2 revisores. 1ª rodada: sem crítico/alto. 2ª rodada: 1 **alto** (contorno da guarda do proxy, que reabriu S-01/S-02) e 2 médios — **corrigidos com testes**; abertos só informativos (ADR 0002) | `docs/architecture/adr-0002-observabilidade-e-publicacao.md` |
| CI com os novos testes e verificação de bundle | Workflow atualizado; **CI remoto ainda não executado** | `.github/workflows/deploy.yml` |
| Verificação visual da interface no navegador | Feita **pelo implementador** em Edge headless (DEMO, LOCAL e PUBLICADO; desktop, tablet e celular); 6 defeitos encontrados e corrigidos com testes. **Inspeção humana em navegador comum pendente** | ADR 0002, "Inspeção visual" |
| Repositório público de dados + Pages | **Pendente (decisão/ação humana)** | `docs/public-snapshots.md`, seção 3 |
| Site do Pages em modo PUBLICADO | **Pendente**: depende do repositório de dados | — |
| Primeira publicação de snapshot real | **Pendente (ação humana)** | — |
| Chamada real a provedores de modelo | **Pendente (decisão humana; custo)** | `npm run model:smoke` |
| A-M3 — listas do Permission Engine | **Adiado por decisão humana; não corrigido** | ADR 0001 |
| R-01, R-02, R-03 — governança, leitura e caminhos | **Abertos**; bloqueiam envio de conteúdo do repositório a provedores e qualquer executor | auditoria humana |
| R-05 — esgotamento de conexões locais | Aberto (baixo); impacto não aumentado pela nova arquitetura | ADR 0001, seção dos Blocos 3 e 4 |
| R-06 — TOCTOU/hardlink no carregador do catálogo | Aberto (baixo); impacto não aumentado | idem |
| Bloco 5 — execução de tarefas e ferramentas | **Bloqueado** por A-M3, R-01, R-02, R-03 e autorização por tarefa | — |
| Bloco 6 — Docker, isolamento, coleta e aprovação | Não iniciado; Docker desativado | — |
| Bloco 7 — PostgreSQL, VPS | Não iniciado | — |
| Cena 3D com os nove agentes | Pendente (etapa E5): a cena exibe quatro estações | README, "Limitação da cena 3D" |
