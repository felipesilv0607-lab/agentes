# ADR 0002 — Observabilidade real e publicação pública de snapshots

**Status:** aceito pelo responsável humano (escopo e hospedagem definidos em 2026-11-24); **implementado e testado localmente e no CI remoto** (run `49417035013`, PR #1, após a integração dos Blocos 1–4 em `94add72`, 2026-12-14); nada foi publicado; **pendente de revisão humana**.
**Escopo:** como o dashboard 3D exibe dados reais do runtime no computador do desenvolvedor e como uma demonstração pública recebe dados reais sem expor o computador nem conteúdo privado.
**Relacionado:** ADR 0001 (runtime próprio), `docs/observability-contracts.md`, `docs/public-snapshots.md`, `docs/model-gateway.md`.

## Contexto

Até os Blocos 1 e 2, o dashboard só tinha dados sintéticos (DEMO) e o runtime local já expunha REST e SSE autenticados, somente leitura e em loopback. Requisitos desta etapa:

1. o dashboard local mostra o estado real dos nove agentes, eventos reais e a saúde do runtime;
2. uma demonstração pública (GitHub Pages) mostra dados reais **selecionados**, inclusive com o computador desligado;
3. nenhum token, credencial, caminho local, hostname, PID, e-mail ou conteúdo privado sai do computador;
4. o site público é somente leitura; o runtime continua sob controle exclusivo do usuário; nenhuma porta é aberta para a internet;
5. nenhum estado simulado é apresentado como real.

Fato importante: **nenhum agente executa nesta etapa**. Os dados reais disponíveis são, portanto, quase estáticos: nove agentes em repouso, zero eventos de tarefas, saúde e postura de segurança do runtime. O dashboard mostra exatamente isso.

## Decisão

### Três fontes de dados, sempre identificadas

| Fonte | Rótulo | Como chega ao navegador | Uso |
|---|---|---|---|
| DEMO | `DEMO` | Fixture no bundle (`DemoAgentProvider`) | Padrão do build; site atual do Pages |
| LOCAL | `LOCAL` | `npm run dev:local` (modo Vite `runtime`): o navegador chama `/runtime-api/*` na mesma origem; o proxy do Vite injeta o token **no lado servidor** | Desenvolvedor, no próprio computador |
| PUBLICADO | `PUBLICADO` | `latest.json` e `index.json` do repositório público de dados (GitHub Pages), lidos sem credenciais | Demonstração pública |

Painéis sem fonte real (categorias de segurança, fluxo de trabalho) continuam rotulados como DEMO. O painel de eventos mostra estado vazio explícito quando não há eventos.

### Arquitetura

```text
 COMPUTADOR DO DESENVOLVEDOR (nada escuta fora de 127.0.0.1)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ Runtime 127.0.0.1:8787 (token Bearer, somente GET)                        │
 │   /health  /api/agents  /api/state  /api/status (novo)  /api/events       │
 │   /api/events/stream (SSE: agents.snapshot, heartbeat)                    │
 │        ▲ token injetado no servidor          ▲ token (somente GET)        │
 │ Vite dev 127.0.0.1:5173 (modo runtime)    Publisher (processo separado)   │
 │   /runtime-api/* → proxy                   coleta → lista de permissão →  │
 │   navegador sem token                      parser estrito → varredura →   │
 │   RuntimeAgentProvider (fetch + SSE)       out/ (ensaio)                  │
 │                                              │ cópia só com confirmação   │
 │                                              ▼ digitada ("PUBLICAR")      │
 │                                  cópia de trabalho do repo de DADOS       │
 │                                  (git commit/push feitos pelo humano)     │
 └──────────────────────────────────────────────┼───────────────────────────┘
                                                │ push manual (fora deste ADR)
 INTERNET (somente leitura)                     ▼
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ Repositório público de dados + GitHub Pages: latest.json, index.json,    │
 │ snapshots/AAAA/MM/*.json  ──GET──►  Dashboard (Pages, modo published)    │
 │                                     PublishedSnapshotProvider: valida,   │
 │                                     mostra idade e "último estado        │
 │                                     conhecido"; offline após 60 min      │
 └──────────────────────────────────────────────────────────────────────────┘
```

### Observabilidade do runtime

- **`GET /api/status`** (autenticado; contrato `RuntimeStatusDto` 1.0): versão do runtime e dos esquemas, `startedAt`, `now`, `uptimeSeconds`, agentes por estado, uso e capacidade do Event Store, streams SSE ativos e limite, conexões abertas e limite, recusas por motivo (somente local), postura de segurança e estado do Model Gateway (sem credenciais).
- A postura de segurança é **tipada por valores fixos** na versão 1.0 (`executors: "not-implemented"`, `isolation: "disabled"`, `permissionEngine: "decides-only"`…). Se o processo tivesse uma postura diferente, o próprio runtime recusaria emitir o status (responde 500), porque passa a resposta pelo parser do contrato antes de enviá-la.
- **Batimento ≠ atividade:** o `heartbeat` do SSE só prova que a conexão está viva; o dashboard o usa para medir a conexão e para atualizar status e eventos, nunca como atividade de agente.

### Publicação

- **Publisher separado** (`apps/publisher`), sem dependências: coleta das rotas autorizadas (todas GET), valida cada resposta pelo contrato, monta o snapshot **campo a campo** (lista de permissão), valida com parser estrito, limita o tamanho (64 KiB), faz varredura de vazamentos e grava no diretório de ensaio com o mesmo layout do repositório de dados. Falha fechada: em qualquer erro nada é gravado e o último snapshot válido permanece.
- **Publicação só por comando explícito e confirmação digitada** (`npm run publish:copy -- --to <dir>`): revalida tudo (parser, hash, varredura) e copia para a cópia de trabalho local do repositório de dados, que precisa ficar **fora** do repositório de código. O Publisher **nunca executa git, nunca faz push e não tem credencial**. Commit e push são feitos pelo humano, depois de revisar o diff.
- **Hospedagem escolhida pelo responsável humano:** repositório público separado, só de dados, com GitHub Pages. Histórico versionado de snapshots nesse repositório (sem PostgreSQL nem serverless nesta fase).
- **Funcionamento offline:** o último snapshot válido continua disponível no Pages. O dashboard mostra a data da publicação, a idade e, acima de 60 minutos, "Runtime offline — último estado conhecido publicado há X".

### Contrato do snapshot público (1.0)

Campos permitidos (e somente eles): `schemaVersion`, `kind`, `publishedAt` (UTC, arredondado a 5 min), `source` (coletor e versão), `runtime` (estado na publicação, versão, faixa de uptime), `security` (postura fixa + gateway ativado/desativado), `agents` (exatamente os nove do catálogo: id, estado, última atividade arredondada ao minuto) e `events` (total, contagem por tipo e até 50 itens com tipo, horário arredondado e agente do catálogo). Detalhes: `docs/observability-contracts.md`.

Excluídos por construção: `currentTask`, prompts, payloads, IDs de eventos e tarefas, `correlation_id`/`trace_id`, instruções, `writeScope`, caminhos, hostname, PID, porta, tokens, credenciais, e-mails, contadores de recusa e provedores/modelos do gateway.

## Alternativas consideradas

| Alternativa | Decisão | Motivo |
|---|---|---|
| Túnel (Cloudflare Tunnel, ngrok) até o runtime | Rejeitada | Abre o computador à internet e expõe a superfície do runtime |
| Token do runtime no bundle (`VITE_*`) | Rejeitada | O bundle é público |
| `EventSource` com token na URL | Rejeitada | Token em URL vaza em logs e histórico; o leitor SSE por `fetch` evita isso |
| Snapshot commitado no repositório de código e publicado pelo deploy | Rejeitada | Mistura dados operacionais e código; cada atualização viraria deploy |
| Serverless com ingestão autenticada (ex.: Worker + KV) | Adiada | Atualização quase ao vivo, mas exige conta e credencial novas e escrita automática; reavaliar quando houver execução real |
| Publisher com push automático | Rejeitada nesta fase | Publicação exige aprovação humana (AGENTS.md) |
| SDK oficial da Anthropic no Model Gateway | Não adotado agora | Runtime sem dependências de produção e gateway neutro entre provedores; HTTP direto com formato conferido na referência da API. Reavaliar ao habilitar uso real |

## Riscos e controles

| Risco | Controle implementado | Testado por |
|---|---|---|
| Token do runtime chegar ao navegador ou ao bundle | Proxy do Vite injeta o token no servidor; variável sem prefixo `VITE_`; modo `runtime` proibido em build; `check-bundle.mjs` procura nome e valor do token | `apps/dashboard/test/integration.test.ts` (navegador nunca envia token); `scripts/check-bundle.mjs` no CI; verificação manual com `curl` (ver README) |
| Outra página aberta no navegador usar o proxy local, que injeta o token (revisão S-01/S-02) | `localProxyGuard` (middleware antes do proxy, aplicado a todo caminho iniciado por `/runtime-api` sem diferenciar caixa; o proxy só encaminha a regex `^/runtime-api/` e repete a mesma regra em `bypass`; `apps/dashboard/proxyGuard.ts`): somente GET, cabeçalho próprio `x-agentes-dashboard: 1` obrigatório (outra origem precisaria de preflight, que é recusado; pedidos `no-cors` não podem enviá-lo), `Origin` igual à própria origem quando presente, `Sec-Fetch-Site: same-origin` quando presente | `apps/dashboard/test/observability.test.ts`; `apps/dashboard/test/proxy.test.ts` (servidor real; variações de prefixo e de caixa); verificação manual: sem cabeçalho, com Origin de outra página, `Sec-Fetch-Site: cross-site`, preflight e Host forjado → 403. O modo `runtime` também recusa `vite preview` e escuta fora de loopback |
| Código do dashboard publicado acessar o computador | CSP `connect-src` = `'self'` (DEMO) ou `'self'` + origem dos dados (PUBLICADO); código LOCAL fora dos bundles. A CSP restringe só o próprio dashboard, não outros sites: a proteção contra outros sites é a guarda do proxy (acima) e a autenticação do runtime | `check-bundle.mjs` (DEMO e PUBLICADO), teste negativo manual |
| Dado privado no snapshot | Lista de permissão campo a campo; parser estrito (chaves desconhecidas e `__proto__` recusadas); varredura de padrões e valores protegidos; limite de 64 KiB | `apps/publisher/test/*.test.ts`, `scripts/observability-contracts.test.mjs` |
| Snapshot inválido substituir o último válido | Validação completa antes de gravar; escrita atômica (temporário + rename); índice corrompido interrompe | `apps/publisher/test/store.test.ts` |
| Simulação apresentada como real | Rótulo da fonte em todas as telas; agente sem estado não é inventado; falha de leitura não é preenchida | `apps/dashboard/test/observability.test.ts` |
| Dados antigos parecerem atuais | Idade sempre exibida; "último estado conhecido"; offline após 60 min | `apps/dashboard/test/observability.test.ts` |
| Resposta adulterada/maliciosa do runtime ou dos dados públicos | Todo dado passa pelo parser do contrato no consumidor; limites de tamanho | testes de provedor e de coleta |
| DNS rebinding contra o proxy local | Vite 6 valida `Host` (`allowedHosts` padrão; 403 verificado manualmente). Para pedidos que passam pelo proxy, o runtime **não** distingue a origem: ele recebe sempre `Host: 127.0.0.1:8787` e nenhum `Origin` (revisão S-03). A barreira nesse caminho é o Vite (Host) mais a guarda do proxy | verificação manual |
| Revelar a rotina do desenvolvedor | Horários públicos arredondados; uptime por faixa | testes do Publisher |

Riscos residuais: um processo local do mesmo usuário (ex.: `curl`) pode forjar os cabeçalhos aceitos pela guarda e ler o runtime pelo proxy sem conhecer o token (modelo de máquina de um único usuário; esse processo já poderia ler o ambiente); um processo local sem token ainda pode ocupar conexões do runtime (R-05); a CSP por meta tag no Pages não protege contra clickjacking (o site não tem ações); o repositório de dados e sua credencial ainda não existem. (O CI remoto passou a executar estas mudanças na run `49417035013`, em 2026-12-14.)

## Revisões independentes (2026-11-24)

Dois revisores somente leitura, em contextos isolados (segurança; código e contratos). São do **mesmo modelo** do implementador e **não substituem a revisão humana**. Nenhum achado crítico ou alto.

| Achado | Gravidade | Situação |
|---|---|---|
| S-01 — proxy local injetava o token para qualquer página em localhost (CORS padrão do Vite aceita origens de loopback) | Médio | Corrigido na 1ª rodada de forma **incompleta** (contornável, ver S2-01); **corrigido de novo na 2ª rodada** |
| S-02 — pedidos `no-cors` de outros sites podiam ocupar as vagas de SSE pelo proxy | Baixo | Idem: incompleto na 1ª rodada; corrigido na 2ª (S2-01) |
| S-03 — ADR atribuía ao runtime a defesa de Origin/DNS rebinding também no caminho do proxy; CSP descrita como proteção contra terceiros | Baixo | **Corrigido** no texto (tabela acima) |
| S-04 / C-05 — leitor SSE não limitava linhas `data:` acumuladas | Baixo | **Corrigido**; teste |
| S-05 — leituras do dashboard carregavam o corpo inteiro antes de checar o tamanho | Baixo | **Corrigido** (`readTextLimited`); teste |
| S-06 — `/api/status` responderia 500 se o isolamento fosse ativado | Info | Mantido de propósito (falha fechada; a postura exige nova versão do contrato) |
| S-07 — valores protegidos curtos e caminho com `\` simples não são procurados literalmente | Info | Mantido: o contrato não tem campo de texto livre; a regex de caminho cobre o caso |
| S-08 — diretório de ensaio aceitava qualquer caminho dentro do repositório (ex.: `apps/dashboard/public`) | Baixo | **Corrigido** (`validateOutDir`); teste |
| S-09 — `mkdir` recursivo antes da checagem de links pode criar diretórios vazios fora do destino | Info | Aberto; nenhum arquivo é gravado fora |
| S-10 — verificação do bundle só procurava `127.0.0.1:8787` | Info | **Corrigido**: qualquer loopback com porta |
| C-01 — `stop()`/`start()` deixava a conexão antiga reagendar e sobrescrever a nova | Médio | **Corrigido** (controlador por conexão); teste |
| C-02 — HMR deixava o provedor antigo com stream aberto | Baixo | **Corrigido** (`import.meta.hot.dispose`) |
| C-03 — sem tempo-limite na fase REST | Baixo | **Corrigido** (watchdog desde o início); teste |
| C-04 — falha da atualização periódica derrubava stream saudável | Baixo | **Corrigido**; teste |
| C-06 — contagem de cópias incluía arquivos pulados; faltava teste incremental | Baixo | **Corrigido**; teste |
| C-07 — 429/5xx com corpo grande virava `bad-response` | Baixo | **Corrigido** (status antes do corpo); teste |
| C-08 — hostname/usuário comparados como trecho geravam falso positivo | Baixo | **Corrigido** (palavra inteira); teste |
| C-09 — o caminho DEMO não ficou idêntico (painel de saúde com aviso, rótulos "DEMO —", "agentes exibidos") | Info | Registrado: cena 3D, seletor e inspetor preservados; textos mudaram |
| C-10 — última atividade só como `HH:MM` em PUBLICADO | Info | **Corrigido**: data e hora |
| C-11 — mesmo ponto de S-03 | Info | Documentado |
| C-12 — lista de modelos com fallback no servidor omite alguns modelos | Info | Mantido: efeito apenas de não usar o fallback |

### Segunda rodada de revisões (2026-11-24, após a inspeção visual)

Mesmos dois papéis, novos contextos isolados, **mesmo modelo** do implementador; não substituem auditoria humana independente. A 2ª rodada **refutou** a correção de S-01/S-02 da 1ª rodada.

| Achado | Gravidade | Situação |
|---|---|---|
| S2-01 / C2-01 — a guarda (montada no connect em `/runtime-api`) não cobria `/runtime-apiapi/...`, que o proxy (casamento por prefixo de texto) encaminhava ao runtime com o token; páginas em `localhost:*` liam `/api/status`, `/api/state` e `/api/events` | **Alto** (confirmado por execução) | **Corrigido**: contexto do proxy em regex `^/runtime-api/`; guarda sem caminho de montagem, aplicada a todo caminho que comece com `/runtime-api` sem diferenciar caixa; `bypass` no proxy com a mesma regra (segunda barreira). Testes com `/runtime-apiapi/status`, `/runtime-apiX`, `/RUNTIME-API` e `/Runtime-Api` contra o servidor real |
| S2-02 — `vite preview --mode runtime` montava o proxy com token sem a guarda | Médio | **Corrigido**: o modo `runtime` é recusado em `preview`; teste |
| S2-03 — `<repo>/..dados` era tratado como fora do repositório (destino e diretório de ensaio) | Baixo | **Corrigido** nos dois pontos; teste |
| S2-04 — `dev:local -- --host` exporia o proxy com token na rede | Baixo (hipótese) | **Corrigido** por precaução: modo `runtime` recusa escuta fora de loopback, antes de abrir porta ou watcher; teste |
| S2-05 — o ADR superestimava a correção de S-01/S-02 | Médio (documentação) | **Corrigido** (esta seção e a tabela acima) |
| S2-06 — `mkdir` recursivo antes da checagem de links (= S-09) | Info | Aberto; descrição mantida |
| C2-02 — dado fora do contrato no SSE não encerrava a conexão HTTP (vagas de SSE podiam se esgotar a cada nova tentativa) | Médio (hipótese forte) | **Corrigido**: toda falha ou fim do stream aborta a conexão da tentativa; teste verifica o sinal abortado |
| C2-03 — o teste da queda do runtime terminava o stream de forma limpa e não exercitava a correção | Baixo | **Corrigido**: runtime em processo separado derrubado com SIGKILL; verificação por mutação (sem a correção o teste falha) |
| C2-04 — documentação da cópia para o repositório de dados omitia que o runtime precisa estar em execução | Baixo | **Corrigido** em `docs/public-snapshots.md` |
| C2-05 — a cópia revalida todo o histórico do ensaio com o catálogo e o contrato atuais (mudança no catálogo bloqueia cópias antigas) | Baixo | Documentado (comportamento de falha fechada, mantido) |
| C2-06 — aviso "valores do último status" mostrava o horário do último dado de agentes | Baixo | **Corrigido**: campo próprio `healthUpdatedAt` |
| C2-07 — leitura do snapshot público sem tempo-limite; duas cadeias de leitura após `stop()`/`start()`; `vite.config.ts`/`proxyGuard.ts` sem typecheck; busca pelo valor do token no CI sem efeito (o build não recebe o token) | Info | **Corrigidos** os três primeiros (15 s; cadeia única; incluídos em `tsconfig.test.json`); o último fica registrado |

## Inspeção visual (2026-11-24)

Feita no Microsoft Edge 158 em modo headless, controlado pelo Chrome DevTools Protocol com um roteiro local (sem dependências instaladas; perfil temporário fora do repositório). Capturas de tela inspecionadas pelo implementador; dados de teste não sensíveis. **Não substitui** a inspeção humana em navegador comum.

| Modo | Verificado | Resultado |
|---|---|---|
| DEMO (build de produção, `vite preview`) | Cena 3D (canvas WebGL), seleção dos nove agentes no seletor com o inspetor acompanhando, painéis de segurança, fluxo e logs rotulados DEMO, larguras 1440, 820 e 390 px (sem rolagem horizontal), console | Aprovado; só avisos preexistentes do three.js no console |
| LOCAL (`vite --mode runtime` + runtime real) | Nove agentes em repouso, painel de saúde, estado vazio de eventos, eventos reais (runtime de teste com 3 eventos), desconexão, reconexão, rótulo LOCAL; token procurado em 54 recursos carregados, no DOM e no storage; cabeçalhos das requisições | Aprovado após as correções V-01 e V-02; token ausente em todos os pontos; nenhuma requisição direta ao runtime |
| PUBLICADO (build de produção com `--mode published`, respostas de `https://example.invalid/agentes-data/*` simuladas pelo navegador) | Snapshot recente, antigo (3 dias), inválido (campo extra) e indisponível; idade, "último estado conhecido", offline, histórico, tarefa nunca exibida, CSP, hosts acessados, celular | Aprovado após as correções V-03 e V-04; a página só acessa a própria origem e a origem dos dados |

Defeitos encontrados na inspeção (não detectados pelos testes automatizados existentes) e corrigidos, cada um com teste de regressão:

| ID | Defeito | Correção |
|---|---|---|
| V-01 | Com o runtime derrubado, o proxy do Vite mantinha o stream SSE aberto; o dashboard só percebia a queda pelo watchdog (45 s) | O proxy destrói a resposta ao navegador quando o runtime aborta no meio da resposta; teste com o servidor de desenvolvimento real (`apps/dashboard/test/proxy.test.ts`) |
| V-02 | Com o stream conectado, o painel mostrava "Streams SSE 0 / 16" até o primeiro batimento (~15 s) | Atualização do status logo após o stream abrir; teste de integração |
| V-03 | Em PUBLICADO, a "última atividade" podia ser posterior à publicação (`publishedAt` arredondado a 5 min; atividade ao minuto) | Publisher limita horários públicos a `publishedAt`; o contrato recusa horário posterior; testes |
| V-04 | Mensagem redundante quando o snapshot é inválido | Texto simplificado |
| V-05 | Métricas de saúde exibidas sem aviso de que eram antigas quando LOCAL estava offline | Aviso "valores do último status recebido" |
| V-06 | Região viva (`role="status"`) no texto que muda a cada 30 s (leitor de tela anunciaria repetidamente) | Região viva movida para o selo de estado da conexão |

Limitações da inspeção: navegador headless (renderização WebGL por software); interação por clique programático, sem teclado real nem leitor de tela; contraste de textos pequenos (`--muted` em 10–11 px) herdado do design existente, não alterado.

## Consequências

- O dashboard ganhou `RuntimeAgentProvider`, `PublishedSnapshotProvider` e o painel "Saúde do runtime", preservando a cena 3D, o seletor dos nove agentes e o inspetor.
- O site publicado continua em DEMO até que o repositório de dados exista e o build do Pages passe a usar `--mode published` com `VITE_AGENTES_PUBLIC_DATA_URL` (decisão e ação humanas).
- Enquanto nenhum agente executar, os dados reais serão: nove agentes em repouso, zero eventos e a postura de segurança. Eventos de execução de tarefas dependem do Bloco 5B, que depende de R-01, R-02, R-03 e A-M3. Os eventos de planejamento do Bloco 5A (ADR 0003) não dependem desses achados, e o Publisher os recusa (falha fechada; ADR 0003, R13 e seção 12.2).
  - **Atualização de 2026-12-17:** o Bloco 5A está **implementado e testado localmente**, aguardando revisão humana, no branch `feat/block-5a`, sem push. O chat vem desligado por padrão (`AGENTES_RUNTIME_CHAT_ENABLED=false`).
  - A falha fechada do Publisher está implementada desde `68e8f70`, em `apps/publisher/src/collect.ts`: recusa o status `2.0` (chat ligado) e qualquer evento com `source` `agentes://runtime/planning`. Testes em `apps/publisher/test/chat-guard.test.ts`.
  - O snapshot público continua no contrato 1.0, sem dados de planejamento.
  - Texto anterior, da época em que a 5A era só proposta: "Os eventos de planejamento propostos para o Bloco 5A (ADR 0003, ainda não implementado) não dependem desses achados, mas o Publisher deverá recusá-los".
