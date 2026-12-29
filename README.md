# Agente.s — AI Software Factory

Agente.s é a base de uma fábrica de software assistida por IA: uma equipe de agentes especializados que trabalha com instruções, limites claros e evidências de execução.

## Estado atual (migração para runtime próprio — Blocos 1 a 4)

A direção aprovada é migrar gradualmente do Codex para um runtime próprio (`docs/architecture/adr-0001-runtime-proprio.md`; observabilidade e publicação em `docs/architecture/adr-0002-observabilidade-e-publicacao.md`; mapa em `docs/project-map.md`; estado consolidado em `docs/roadmap.md`). **Nenhum agente autônomo executa**: o runtime não executa ferramentas, não escreve arquivos e nenhum agente chama modelos. O Model Gateway existe, mas está desativado por padrão, não tem rota HTTP e não tem chamador.

Legenda: **Implementado e testado** (código com testes automatizados executados localmente e no CI do GitHub; primeira execução remota: run [`45249410602`](https://github.com/felipesilv0607-lab/agentes/actions/runs/45249410602), 2026-11-23, com sucesso); **Parcial** (existe, mas sem a integração que o torna efetivo); **Planejado** (decisão aprovada, sem código); **Pendente de validação independente** (sem revisão independente de código e de segurança).

| Componente | Estado |
|---|---|
| Catálogo neutro (`packages/agent-catalog`): nove agentes, instruções neutras do runtime e cópia legada congelada do Codex | Implementado e testado |
| Adaptadores gerados: `.codex/agents/*.toml` (temporários; idênticos byte a byte aos TOMLs do working tree antes da migração, conforme SHA-256 registrados pelo implementador; só 3 deles têm referência independente no histórico do Git) e `apps/dashboard/src/data/agentCatalog.ts` | Implementado e testado |
| Contratos (`packages/contracts`): eventos e API REST/SSE | Implementado e testado; nenhum produtor real de eventos |
| Runtime (`apps/runtime`): API REST + SSE somente leitura em loopback, token local, Event Store em memória | Implementado e testado (uso local) |
| Permission Engine (negação por padrão) | **Parcial**: decide, é testado e é consultado pelas ferramentas de arquivo do 5B, atrás da S20 fechada; não é barreira comprovada para execução real. Listas de governança e de leitura (A-M3) com fonte única e ampliadas em 2026-12-17 (ADR 0005); `coordinator` e `developer` com escrita só por lista explícita. Sem execução real, ainda sem efeito operacional |
| CI (`.github/workflows/deploy.yml`): testes, paridade, typecheck, auditoria e testes do runtime; executa em `push` na `main`, `pull_request` para a `main` (sem publicar) e `workflow_dispatch` | Implementado e validado localmente e no GitHub Actions: run [`45249410602`](https://github.com/felipesilv0607-lab/agentes/actions/runs/45249410602) (PR #1, evento `pull_request`, commit `47838f9`, 2026-11-23 19:29 UTC), `verify-and-build` e `scope-checker-tests` com sucesso e `deploy` ignorado (ver "Caminho de validação do CI"). Com os Blocos 1–4 integrados: run [`49417035013`](https://github.com/felipesilv0607-lab/agentes/actions/runs/49417035013) (PR #1, commit `94add72`, 2026-12-14), também com sucesso e com os passos do Publisher, dos testes do dashboard e da verificação de bundle |
| Dashboard (`apps/dashboard`): escritório virtual 3D e seletor com os nove agentes; três fontes de dados identificadas (DEMO, LOCAL, PUBLICADO) | Implementado; a cena 3D tem uma estação para cada um dos nove agentes (teste `officeLayout.test.ts`; inspeção humana pendente). O site publicado continua em DEMO |
| Model Gateway (Bloco 3, `apps/runtime/src/models`): Ollama, OpenAI e Anthropic, interface comum, desativado por padrão, sem rota HTTP e sem chamador | Implementado e testado **localmente** com provedores simulados; nenhuma chamada real feita; testado também no CI remoto (run `49417035013`) (`docs/model-gateway.md`) |
| Observabilidade: `GET /api/status`, `RuntimeAgentProvider` (REST + SSE com reconexão), painel de saúde, eventos reais (Bloco 4) | Implementado e testado **localmente** (inclui integração com o runtime real) e no CI remoto (run `49417035013`) |
| Publisher (`apps/publisher`): snapshot público por lista de permissão, em modo de ensaio; cópia para o repositório de dados só com confirmação humana; sem git e sem credencial | Implementado e testado **localmente** e no CI remoto (run `49417035013`); repositório de dados ainda não criado; **nada publicado** (`docs/public-snapshots.md`) |
| Regras (`AGENTS.md`) e padrões (`standards/`) | Documentados; os testes verificam o texto, não a aplicação técnica |
| Bloco 5A (chat, planejamento e orquestração determinística, sem execução), execução de tarefas e ferramentas (Bloco 5B), isolamento Docker (Bloco 6), PostgreSQL e VPS (Bloco 7) | **Não concluídos**. A 5A está especificada na ADR 0003 (aceita em 2026-12-14; decisões H1–H6 registradas) e implementada e testada localmente numa branch de trabalho, aguardando revisão humana (estado em `docs/roadmap.md`); o chat fica desativado por padrão. A 5B está bloqueada (execução real desativada): as fundações (Approval Service, Workspace Manager, changeset) e o Sandbox Runner com Docker estão implementados e testados. A ADR 0004 rev. 2 foi aceita em 2026-12-23 com a S20 fechada: existem rotas atrás de flag, e aprovar responde 423. Docker desativado no runtime (ADR 0006, proposta). Estado atual: `docs/plano-conclusao.md`, §0.12 |
| Blocos 1 a 4 como um todo | Integrados em `feat/runtime-blocks-1-2` (merge commit `94add72`, PR #2) e validados no CI remoto (run `49417035013`); **pendentes de revisão humana** e de merge na `main` (PR #1) |

## Agentes

| Agente | Responsabilidade | Modo | Pode alterar | Sessão pai (Codex legado) |
|---|---|---|---|---|
| `coordinator` | Planeja, delega, evita conflitos de escrita e consolida evidências | Escrita no workspace | `apps/dashboard/src/**`, `apps/runtime/src/**`, `apps/runtime/test/**`, `README.md`, `docs/**`, sempre menos os arquivos de governança e os caminhos restritos (ADR 0005, G3) | Escrita no workspace |
| `developer` | Implementa mudanças de escopo definido | Escrita no workspace | `apps/dashboard/src/**`, `apps/runtime/src/**`, `apps/runtime/test/**`, `README.md`, `docs/**`, sempre menos os arquivos de governança e os caminhos restritos (ADR 0005, G3) | Escrita no workspace |
| `code-reviewer` | Revisa mudanças de forma independente | Somente leitura | Nada | Somente leitura |
| `security-reviewer` | Revisa segurança conforme as 16 categorias do baseline | Somente leitura | Nada | Somente leitura |
| `architect` | Avalia decisões técnicas, contratos e trade-offs | Somente leitura | Nada | Somente leitura |
| `qa-engineer` | Projeta, escreve e executa testes | Somente testes | `scripts/**/*.test.mjs`, `scripts/fixtures/**`, `apps/dashboard/src/**/*.test.ts`, `apps/dashboard/src/**/*.test.tsx`, exceto os testes de governança `scripts/agent-catalog.test.mjs`, `scripts/agent-scope-check.test.mjs` e `scripts/security-baseline.test.mjs` | Escrita no workspace |
| `devops-engineer` | Mantém os workflows de CI/CD; propõe, sem aplicar, mudanças fora do escopo | CI/CD sem publicação | `.github/workflows/**` (caminho restrito: no runtime próprio, só com concessão explícita da tarefa e revisão de segurança, ainda não implementada; no verificador legado, é violação com código 1 enquanto não houver concessão consumida (ADR 0005, G4)) | Escrita no workspace |
| `documentation-engineer` | Mantém a documentação alinhada a evidências verificadas | Somente documentação | `README.md`, `docs/**`, exceto `docs/architecture/**` (governança) | Escrita no workspace |
| `accessibility-ux-reviewer` | Revisa acessibilidade (WCAG) e UX | Somente leitura | Nada | Somente leitura |

- **Nenhum agente tem autoridade própria para commit, push, PR, deploy ou `workflow_dispatch`.** O `devops-engineer` também não pode alterar `apps/dashboard/vite.config.ts`, dependências nem configurações do repositório.
- Responsabilidades, limites e permissões completos: `standards/AI-AGENT-POLICY.md`, seção 2.
- As definições contêm instruções em texto. Elas não criam um serviço, painel, dependência ou execução automática.
- A fonte única dos agentes é o catálogo neutro `packages/agent-catalog`: metadados em `agents.json` e **instruções neutras** em `instructions/<id>.md`, as únicas que o runtime carrega. A cópia **legada congelada** das instruções do Codex fica em `adapters/codex/instructions/<id>.md` e só gera os TOMLs. As 14 diferenças permitidas entre as duas versões estão em `adapters/codex/instruction-differences.json` (parágrafo, SHA-256 dos dois textos e justificativa); qualquer outra diferença falha no gerador e nos testes.
- O catálogo do dashboard (`apps/dashboard/src/data/agentCatalog.ts`, sem instruções) e os TOMLs de `.codex/agents/` são **gerados** por `node scripts/generate-agent-adapters.mjs --write` e conferidos por `--check`. Para alterar um agente, edite o catálogo neutro e regenere; não edite os arquivos gerados.
- `scripts/agent-adapters.test.mjs` verifica o catálogo neutro, a equivalência legado × neutro e a paridade byte a byte dos adaptadores; `scripts/agent-catalog.test.mjs` verifica a correspondência do catálogo do dashboard com `.codex/agents/`, os escopos de escrita e a cobertura na política.

## Uso legado com o Codex (durante a transição)

Enquanto o runtime próprio não executa agentes, as nove definições continuam utilizáveis no Codex por meio dos TOMLs gerados. Esta seção descreve **somente** esse uso legado; os procedimentos abaixo não se aplicam ao runtime próprio.

### Sessões por agente

Os subagentes herdam o sandbox e as aprovações da sessão pai; um arquivo de agente não muda isso e o `coordinator` também não pode mudar.

- **Somente leitura** (`architect`, `code-reviewer`, `security-reviewer`, `accessibility-ux-reviewer`): execute em sessão independente com `codex exec --sandbox read-only -c approval_policy="never" "..."` (ver "Revisões somente leitura"). Executados a partir de uma sessão com escrita, eles poderão escrever.
- **Escritores** (`coordinator`, `developer`, `qa-engineer`, `devops-engineer`, `documentation-engineer`): `codex exec --sandbox workspace-write -c approval_policy="never" "..."`. Esse modo permite alterar **qualquer** arquivo do workspace; o escopo de cada papel é verificado depois da tarefa (ver "Verificação de escopo de escrita").

### Verificação de escopo de escrita

Executado pelo `coordinator` ou por você; **a execução feita pelo próprio agente verificado não vale como evidência**.

1. Antes da tarefa, com o repositório no commit-base revisado e os arquivos de governança sem alterações, crie o snapshot em um **diretório novo, fora do repositório e fora do alcance de escrita do agente**:

   ```text
   node scripts/agent-scope-check.mjs snapshot --agent <id> --out <diretório novo>
   ```

   O diretório recebe `snapshot.json` e uma cópia do verificador (`agent-scope-check.mjs`). Anote os dois SHA-256 impressos (`SHA256` e `VERIFICADOR_SHA256`) fora do alcance do agente.

2. Confira o hash da cópia do verificador (por exemplo, `Get-FileHash <diretório>\agent-scope-check.mjs`) e execute a tarefa **por meio dessa cópia**, a partir da raiz do repositório e de um PowerShell (não de `cmd.exe`, que procura executáveis primeiro no diretório atual):

   ```text
   node <diretório>/agent-scope-check.mjs run --agent <id> --snapshot <diretório>/snapshot.json --sha256 <SHA256> -- <programa do agente> [argumentos]
   ```

   O `run` inicia o agente, espera o fim, **confirma com o sistema operacional que nenhum processo dele restou** (encerrando os que sobraram) e só então verifica. É o único comando que devolve `0`. O agente não recebe entrada pelo terminal: passe o pedido como argumento. No Windows o programa precisa ser um `.exe`; para um `.cmd` (caso do Codex instalado pelo npm), use `cmd.exe /d /c <comando>`, sabendo que o `cmd.exe` interpreta `%`, `&`, `|` e `^` do texto.

3. Se o agente já rodou de outra forma, **não execute `git status`, `git diff` ou outros comandos git no repositório antes** e use `check` com as mesmas opções (sem o `--` e o programa). Ele aponta violações (saída `1`), mas não tem como provar que o agente terminou: sem violações, a saída é `2` e a integridade **não** é declarada.

O que o verificador faz:
- no snapshot, lê o escopo de **todos** os agentes do catálogo **no commit-base**, como dado (análise estática do texto, sem executar o TypeScript), e o grava no snapshot;
- no snapshot, **recusa um estado inicial não confiável** (saída `2`, com o motivo): verificador em execução diferente do commit-base; objetos de substituição (`git replace`); entradas com `skip-worktree`/`assume-unchanged`; configuração local que executa programas, inclui outra configuração ou redireciona o repositório (por exemplo, `core.fsmonitor`, `core.hooksPath`, `filter.*`, `diff.*.textconv`, `include.*`, `alias.*`, `credential.*helper`); hooks ativos (qualquer arquivo de `.git/hooks/` que não seja `*.sample` do Git); worktrees, submódulos, `alternates`, `grafts` e `config.worktree`; arquivos de governança diferentes do commit-base (conteúdo, índice, ausentes ou novos);
- no check, não lê nada do commit-base: usa somente o snapshot e o disco, e recusa executar a cópia do verificador que está dentro do repositório ou uma cópia cujo hash difira do registrado;
- compara **todo o workspace** por SHA-256 do conteúdo (arquivos rastreados, não rastreados e ignorados), sem depender do índice, do cache de data/tamanho do Git nem das regras de `.gitignore`; links simbólicos e junctions são registrados sem ser seguidos;
- compara por leitura direta do disco, **antes de qualquer comando git**, `config`, `config.worktree`, `commondir`, `objects/info/alternates`, `objects/info/http-alternates`, `shallow` e, recursivamente, `hooks/`, `info/`, `worktrees/` e `modules/` de `.git/`. Se algo mudou, é violação e **nenhum comando git é executado** (o índice, as referências e os commits ficam sem verificação, com aviso);
- com `.git/` inalterado, compara o índice e as referências (branches, tags, stash, `refs/replace`, HEAD) e lista os arquivos de commits feitos durante a tarefa. Os comandos git usados não aplicam filtros e rodam sem variáveis `GIT_*` herdadas, sem objetos de substituição e sem configuração global ou de sistema;
- ao final, lê de novo `.git/` e o workspace; se algo mudou **durante** a verificação (processo concorrente), descarta o resultado (saída `2`). A comparação inclui identidade, tamanho e datas de cada arquivo, então trocar e destrocar um arquivo entre as leituras também é visto. O snapshot faz a mesma revalidação;
- lê cada arquivo por uma única função (`readStable`): abre sem seguir links e sem bloquear em FIFO, confere pelo descritor que é o mesmo arquivo, lê dele e confere de novo. Troca, crescimento, remoção ou arquivo acima de 256 MiB → saída `2`. Hardlink novo é violação;
- trata como violação, para qualquer agente, alterações nos **arquivos de governança**: a lista vem de uma **fonte única**, `packages/agent-catalog/src/governance.ts`, lida **do commit-base** como dado e somada a um piso fixo (`PROTECTED_PATHS`: `AGENTS.md`/`AGENTS.override.md` em qualquer nível, `standards/**`, catálogo e tipos do dashboard, verificador e testes de governança, `.codex/**` e o próprio `governance.ts`), sem diferenciar maiúsculas/minúsculas. O snapshot é da versão 3 (snapshots da versão 2 são recusados) e exige que `governance.ts` exista e seja válido no commit-base; alterações em caminho restrito (`.github/**`), mesmo dentro do escopo do papel, são **violação (código 1)** enquanto não existir concessão válida, registrada e consumida (ADR 0005, G4, decisão de 2026-12-17). O código 3 fica reservado para esse caso e hoje nenhum caminho o produz; um snapshot com o campo `grants` é recusado (código 2);
- trata como violação caminhos inseguros (`..`, absolutos, barra invertida, componentes `.git` em qualquer caixa e variantes do Windows como `.git.` e `GIT~1`), diferenças de maiúsculas/minúsculas, links simbólicos ou junctions novos em qualquer ponto do caminho e repositórios Git aninhados (inclusive `.GIT`);
- recusa (saída `2`) índice com `skip-worktree` ou `assume-unchanged`, snapshot com hash diferente ou de outro agente e commit-base que deixou de ser ancestral de `HEAD`;
- não atribui ao agente alterações que já existiam no snapshot e não mudaram.

Saídas: `0` sem violações **e com o encerramento do agente confirmado** (só `run`); `1` com violações; `2` diante de erro, encerramento não confirmado, estado não confiável ou resultado ambíguo (falha fechada).

**Limitações:**
- o verificador **detecta** violações depois da tarefa; ele **não impede tecnicamente** uma escrita fora do escopo;
- **diretório do snapshot e confiança nos hashes:** a garantia depende de o agente não conseguir escrever no diretório do snapshot. Se conseguir, ela vem somente da conferência manual dos dois SHA-256 anotados fora do alcance do agente; ainda resta a janela entre conferir o hash da cópia e executá-la;
- **confiança no ponto de partida:** o snapshot compara o verificador em execução com o commit-base usando o próprio código em execução; quem cria o snapshot deve partir de um commit revisado, com `git status` limpo nos arquivos de governança;
- **execução automática de Git por IDEs, extensões ou pelo próprio agente:** comandos git executados durante a tarefa (por exemplo, `git status` de uma IDE) podem executar uma configuração maliciosa criada pelo agente **antes** do check; o check detecta a alteração em `.git/`, mas não desfaz o que já foi executado. Feche IDEs e ferramentas que executem git no repositório durante tarefas de agentes;
- **ferramentas externas e variáveis de ambiente:** o verificador descarta as variáveis `GIT_*` e a configuração global e de sistema, mas confia no `git` e no `node` encontrados no `PATH` da sessão de quem o executa;
- exclusões técnicas, não inventariadas: `node_modules/**`, `apps/dashboard/node_modules/**`, `apps/runtime/node_modules/**`, `apps/dashboard/dist/**` e `apps/dashboard/tsconfig.tsbuildinfo` (um link ou junction nesses caminhos ainda é detectado; `node_modules` e `.tsbuildinfo` em qualquer outro lugar são verificados). Depois de tarefas de agentes, reinstale as dependências com `npm ci` antes de executar build ou testes que as carreguem;
- dentro de `.git/`, somente os itens listados acima, o índice e as referências são verificados; objetos do Git (por exemplo, `objects/` e `packed-refs` alterados sem mudar referências) não são inspecionados um a um;
- diretórios vazios novos não são registrados (somente arquivos, links e repositórios aninhados);
- **Alternate Data Streams do NTFS** (por exemplo, `arquivo.md:oculto`) não são detectados: o conteúdo principal do arquivo não muda;
- o conteúdo interno do `.git` de repositórios aninhados não é inspecionado (a simples presença já é violação);
- **escritas depois da última leitura não são vistas por nenhuma leitura.** Por isso a saída `0` exige o `run`. A confirmação cobre todos os descendentes do agente, mesmo destacados: Job Object no Windows, namespace de PID no Linux. Ela **não** cobre trabalho entregue a um serviço de fora (WMI, Agendador de Tarefas, systemd, Docker, outro computador), outros programas seus gravando no repositório nem um agente que ataque o próprio verificador com a mesma conta;
- **Windows e Linux não são equivalentes:** o Windows não tem `O_NOFOLLOW`; um link plantado no instante da abertura chega a ser aberto, mas a identidade difere e o resultado é descartado. No Linux, o `run` depende do `unshare` com namespaces de usuário; onde o sistema os proíbe (por exemplo, o padrão do Ubuntu 24.04), o agente não é iniciado e a saída é `2`. Em outros sistemas, o `run` é recusado;
- o `run` foi testado com programas de teste, **ainda não com o Codex real**, cujo sandbox pode reagir ao Job Object ou ao namespace;
- **falsos positivos possíveis no uso real** (tratados como violação ou erro até revisão humana): `fetch` automático de uma IDE (altera `refs/remotes`); extensões que escrevem em `.git/config`; arquivos temporários do Vite (`apps/dashboard/vite.config.ts.timestamp-*.mjs`) presentes durante um build; build ou testes executados durante a tarefa que gravem fora das exclusões técnicas; a configuração `safe.directory` global é ignorada, então um repositório de outro dono faz o verificador falhar (saída `2`);
- o verificador só é válido a partir de um commit-base que já o contenha.

Os testes do verificador (`scripts/agent-scope-check.test.mjs`) rodam no CI no job separado `scope-checker-tests` (check obrigatório na proteção da `main`). A duplicata que a revisão 2 da ADR 0005 (achado M3) havia acrescentado ao job `verify-and-build` foi retirada por decisão humana de 2026-12-18; `scripts/governance.test.mjs` continua no `verify-and-build`. **Implementado localmente; ainda não observado no CI remoto.**

**Papel do verificador na migração:** o `agent-scope-check` é uma ferramenta de **detecção auxiliar** para tarefas executadas no Codex. Ele **não** é barreira de segurança do runtime próprio e não receberá novas responsabilidades de proteção; a aplicação de permissões caberá ao Permission Engine (negação por padrão) e ao isolamento da Arquitetura B. O catálogo neutro (`packages/agent-catalog/**`) não está na lista de arquivos protegidos do verificador (ver ADR 0001, "Consequências e riscos").

### Revisões somente leitura

Segundo a documentação oficial do Codex, um arquivo de agente personalizado **não** substitui `sandbox_mode` nem `approval_policy`: o subagente herda o sandbox e as aprovações da sessão pai. Uma instrução textual "somente leitura" não é uma barreira técnica.

O modo `read-only`, sozinho, não basta: segundo a documentação oficial, nele o agente "can't edit files or run commands without approval". Ou seja, uma ação fora do sandbox ainda pode ser **solicitada** e, se alguém aprovar, executada. Por isso a revisão precisa combinar dois controles na sessão pai:

- `sandbox_mode = "read-only"`: o sandbox bloqueia escrita;
- `approval_policy = "never"`: nenhuma solicitação de escalonamento é apresentada; a ação que exigiria aprovação falha.

Execução recomendada (não interativa):

```text
codex exec --sandbox read-only -c approval_policy="never" "Peça ao code-reviewer para revisar o diff atual."
```

Em fluxos não interativos, a documentação oficial informa que "an action that needs new approval fails and Codex surfaces the error back to the parent workflow".

Em sessões interativas (CLI, app ou IDE):

1. selecione o modo de permissões somente leitura **antes** de delegar a revisão; os subagentes herdam as permissões do turno pai, inclusive mudanças feitas com `/permissions` ou `--yolo`;
2. **negue** qualquer pedido de aprovação ou de escalonamento que surgir durante uma revisão, inclusive os vindos de threads de subagentes;
3. não use `--yolo`, "Full access" nem "Approve for me" durante revisões.

A combinação `--sandbox read-only -c approval_policy="never"` foi aceita pelo Codex CLI 0.153.4 (`codex doctor` reporta `approval policy: Never`). O bloqueio de escrita do sandbox `read-only` foi verificado localmente com `codex sandbox` (Windows). O **teste ponta a ponta com os subagentes revisores ainda está pendente** e nenhuma proteção efetiva dos revisores deve ser declarada antes dele.

## Limitação da cena 3D

O seletor, o inspetor e a cena 3D exibem os nove agentes: a cena tem uma estação (mesa e personagem) para cada agente recebido (`apps/dashboard/src/features/virtual-office/officeLayout.ts`; teste `apps/dashboard/test/officeLayout.test.ts`). A verificação visual foi feita pelo implementador em navegador headless; a inspeção humana em navegador comum continua pendente.

## Runtime local (Bloco 2)

```text
cd apps/runtime
npm ci --ignore-scripts                      # somente @types/node (desenvolvimento)
$env:AGENTES_RUNTIME_TOKEN = "<token>"       # PowerShell; gere com:
# node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
npm start                                    # http://127.0.0.1:8787
```

| Rota | Autenticação | Conteúdo |
|---|---|---|
| `GET /health` | não | `{"status":"ok"}` |
| `GET /api/agents`, `GET /api/agents/:id` | Bearer | Metadados do catálogo (sem instruções) |
| `GET /api/state` | Bearer | Estado dos agentes (`AgentsSnapshotDto`; todos em repouso) |
| `GET /api/status` | Bearer | Saúde, capacidade e postura de segurança (`RuntimeStatusDto`; sem caminhos, hostname, PID, token ou chaves) |
| `GET /api/events?after=&limit=` | Bearer | Eventos do Event Store em memória |
| `GET /api/events/stream` | Bearer | SSE: `agents.snapshot` e `heartbeat` |

Controles implementados e testados (`apps/runtime/test/`): escuta só em loopback; token obrigatório (32+ caracteres, comparação em tempo constante, nunca registrado); `Host` validado contra DNS rebinding; `Origin` e CORS só para origens de loopback configuradas (`AGENTES_RUNTIME_ALLOWED_ORIGINS`); somente `GET`; corpo, consulta não documentada e caminhos não canônicos recusados; limites de streams SSE, de buffer por stream (cliente que não lê é desconectado) e de conexões; erros sem detalhes internos. Permission Engine (decisões testadas, **não** aplicadas): ele decide, com negação por padrão, negar publicação, escrita no repositório original, execução de comandos, rede e modelos, e decide negar escrita em workspace isolado enquanto o isolamento (Arquitetura B) estiver desativado, o que não é configurável por ambiente. O Permission Engine decide negar operações não permitidas, mas ainda não existe executor que aplique essas decisões. Até a implementação e validação dessa integração, a execução de agentes escritores permanece desabilitada.

Chat do Bloco 5A (implementado e testado localmente, aguardando revisão humana; ADR 0003): `AGENTES_RUNTIME_CHAT_ENABLED` aceita só `true` ou `false` e vem **desligado** por padrão. Desligado, o runtime ignora `AGENTES_RUNTIME_WRITE_TOKEN` e se comporta exatamente como descrito acima. Ligado, exige `AGENTES_RUNTIME_WRITE_TOKEN` com a mesma política de formato do token de leitura e diferente dele. Ligado, o runtime expõe as rotas de chat (só planejamento: conversas, mensagens, planos e cancelamento; **nenhuma** rota de aprovação nem de execução) com o token de escrita; desligado, os caminhos de chat respondem como caminhos inexistentes (mesmas respostas de antes). O Publisher recusa iniciar se `AGENTES_RUNTIME_WRITE_TOKEN` estiver no ambiente dele (K10) e aceita só o status 1.0.

Proxy do dashboard com o chat (passo 8): o processo do Vite só lê `AGENTES_RUNTIME_WRITE_TOKEN` com `AGENTES_RUNTIME_CHAT_ENABLED=true` no **próprio** ambiente. A guarda aceita só a lista fechada de rotas de chat, com `Host` e `Origin` fixos (`127.0.0.1:<porta>`; abra o dashboard por `http://127.0.0.1:5173/agentes/`, não por `localhost`), `Sec-Fetch-Site: same-origin` obrigatório em POST e caminho canônico; injeta o token de escrita só ali e no stream de eventos; erros do proxy são registrados sem URL. Runtime e dashboard precisam da **mesma** configuração de chat: com o chat ligado só no dashboard, o runtime recusa o stream (401) e o painel fica desconectado.

Limitações: o Event Store é em memória (perde dados ao encerrar; cada evento limitado a 64 KiB e o total à capacidade configurada) e ainda não tem produtor real; nenhum executor consulta o Permission Engine ainda, portanto ele **não é barreira comprovada** para execução real; sem TLS nem usuários (uso local apenas).

## Arquitetura (resumo)

```text
Runtime local (127.0.0.1:8787, token)  ──GET──►  Vite dev (proxy injeta o token)  ──►  Dashboard LOCAL
        │ GET (token)
        ▼
Publisher (ensaio → confirmação humana) ──► cópia de trabalho do repositório PÚBLICO DE DADOS
                                             (commit/push manuais) ──► GitHub Pages ──GET──► Dashboard PUBLICADO
```

Nenhuma porta do computador é aberta para a internet; o site público só lê arquivos estáticos e não tem nenhuma ação. Detalhes, alternativas e riscos: ADR 0002.

## Executar no Windows (PowerShell)

Pré-requisitos: Node 24; `npm ci` em `apps/dashboard` e `npm ci --ignore-scripts` em `apps/runtime`.

1. Gere um token e inicie o runtime (terminal 1):

   ```text
   $env:AGENTES_RUNTIME_TOKEN = node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   cd apps/runtime
   npm start
   ```

2. Inicie o dashboard com a fonte LOCAL (terminal 2, **mesmo** token; a variável não tem prefixo `VITE_` e só o proxy do Vite a lê):

   ```text
   $env:AGENTES_RUNTIME_TOKEN = "<mesmo token>"
   cd apps/dashboard
   npm run dev:local                            # http://127.0.0.1:5173/agentes/
   ```

   O navegador chama `/runtime-api/*` na mesma origem, sem token; o proxy acrescenta o token. Uma guarda antes do proxy recusa (403) pedidos que não sejam GET de mesma origem com o cabeçalho próprio do dashboard, para que outras páginas abertas no navegador não usem o token. O painel "Saúde do runtime" mostra conexão, versão, tempo ativo, agentes, eventos, streams, conexões, Model Gateway e a postura de segurança efetivamente configurada. Se o runtime cair, o dashboard mostra "offline", mantém o último estado conhecido rotulado como tal e reconecta sozinho.

3. Opcional, chat de planejamento (Bloco 5A; **desligado por padrão**). Nos **dois** terminais, antes de iniciar, defina o mesmo par de variáveis; o token de escrita precisa ser diferente do de leitura:

   ```text
   $env:AGENTES_RUNTIME_CHAT_ENABLED = "true"
   $env:AGENTES_RUNTIME_WRITE_TOKEN = "<outro token gerado como o primeiro>"
   ```

   Abra `http://127.0.0.1:5173/agentes/` (não `localhost`) e use a aba "Conversas". O orquestrador só propõe planos (quais dos nove agentes fariam cada passo); não há aprovação nem execução, e a única ação é cancelar o plano. O histórico fica só na memória do runtime. Com o chat ligado, o Publisher recusa iniciar se a variável do token de escrita estiver no ambiente dele: use outro terminal.

4. Sem runtime: `npm run dev` mostra a fonte DEMO (dados sintéticos rotulados) e um chat DEMO que roda o orquestrador no próprio navegador, sem gravar nada. Nenhum build (inclusive o do GitHub Pages) oferece chat: não há provedor, rota nem orquestrador no bundle, e o item "Conversas" não aparece.

Model Gateway (opcional, desativado por padrão): `docs/model-gateway.md`.

## Demonstração pública

O dashboard público lê o último snapshot validado de um repositório **separado**, só de dados, publicado no GitHub Pages. Gerar, inspecionar e publicar: `docs/public-snapshots.md`. Estado: Publisher pronto em modo de ensaio; repositório de dados ainda não criado; **nenhum snapshot publicado**; o site atual do Pages continua em DEMO.

## Verificações

Na raiz do repositório:

```text
node --test scripts/contract.test.mjs scripts/security-baseline.test.mjs scripts/encoding.test.mjs
node --test scripts/agent-adapters.test.mjs scripts/contracts-package.test.mjs scripts/agent-catalog.test.mjs scripts/observability-contracts.test.mjs
node --test scripts/governance.test.mjs scripts/agent-scope-check.test.mjs   # fonte única de governança e verificador de escopo
node scripts/generate-agent-adapters.mjs --check
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/contracts/tsconfig.json
node apps/dashboard/node_modules/typescript/bin/tsc -p packages/agent-catalog/tsconfig.json
```

Os testes importam arquivos TypeScript diretamente; é necessário Node 24 (o mesmo do CI).

Em `apps/runtime` (o typecheck reutiliza o TypeScript 5.9.3 instalado em `apps/dashboard`; rode `npm ci` lá antes):

```text
npm ci --ignore-scripts
npm audit --audit-level=high
npm run typecheck
npm test
```

Em `apps/dashboard` (`typecheck:test` e `test` usam o `@types/node` do runtime; rode `npm ci --ignore-scripts` em `apps/runtime` antes):

```text
npm ci
npm audit --audit-level=high
npm run typecheck
npm run typecheck:test
npm test
npm run build
node scripts/check-bundle.mjs --mode demo
```

Em `apps/publisher` (sem dependências próprias):

```text
npm run typecheck
npm test
```

O workflow de deploy executa essas verificações no job `verify-and-build` (o `agent-scope-check.test.mjs` roda no job separado `scope-checker-tests`). O artefato publicado é construído no job `build-pages-artifact` (P1, ADR 0005): runner novo, checkout limpo do mesmo commit, sem cache de dependências compartilhado e sem executar testes; ele só roda depois do `verify-and-build`, e o `deploy` depende dos dois. A publicação continua só a partir da `main`, se tudo passar. ~~Implementado localmente; ainda não executado no CI remoto.~~ **Atualização de 2026-12-19: verificado no CI remoto no evento `pull_request`** (run [`50422576393`](https://github.com/felipesilv0607-lab/agentes/actions/runs/50422576393)); o envio do artefato e o `deploy` no evento `push` da `main` só serão exercitados depois de um merge.

**Atualização de 2026-12-18:** o parágrafo seguinte é o registro original de 19/11/2026 e está **superado**: desde 2026-12-14 a `main` tem proteção de branch (Política A: PR, 1 aprovação, checks obrigatórios `verify-and-build` e `scope-checker-tests`, sem bypass de administrador; ver `docs/dashboard-risk-assessment.md`). `build-pages-artifact` **não** é check obrigatório; torná-lo obrigatório exige mudança humana na proteção.

**Governança pendente (registro de 19/11/2026):** a `main` ainda não está protegida e não há verificações obrigatórias em Pull Requests. Uma alteração pode chegar à `main` sem verificação (ela não é publicada, mas fica na branch). O procedimento exato (pré-requisito de verificação em Pull Requests e ruleset `protect-main`) está em `docs/dashboard-risk-assessment.md`, seção "Governança do repositório".

### Caminho de validação do CI

O workflow executa em três eventos:

| Evento | Jobs executados | Publica? |
|---|---|---|
| `push` na `main` | `verify-and-build`, `scope-checker-tests`, `build-pages-artifact`, `deploy` | Sim, se a verificação e o build do artefato passarem e o commit ainda for o HEAD da `main` |
| `pull_request` para a `main` | `verify-and-build`, `scope-checker-tests`, `build-pages-artifact` (sem envio do artefato) | **Não**: o `deploy` é excluído explicitamente nesse evento |
| `workflow_dispatch` | `verify-and-build`, `scope-checker-tests`, `build-pages-artifact`; `deploy` só na `main` | Somente na `main` |

Desde P1 (2026-12-18, local, ainda não executado no CI remoto), a tabela acima inclui `build-pages-artifact`; as execuções remotas citadas abaixo são anteriores a essa mudança.

**Primeira execução remota com M3 e P1 (2026-12-19):** run [`50422576393`](https://github.com/felipesilv0607-lab/agentes/actions/runs/50422576393), PR #3 (rascunho, `feat/block-5a` → `main`, commit `ba1aa10`), evento `pull_request`, 2026-12-19 01:03–01:05 UTC, **sucesso**: `verify-and-build` aprovado (scripts 168/168, runtime 221/221, orquestrador 284/284, publisher 50/50, dashboard 77/77, **0 pulados**: os testes de link simbólico de arquivo rodaram no Ubuntu; `npm audit` 0 no dashboard e no runtime; Vite 6.4.6; sem `agent-scope-check.test.mjs`), `scope-checker-tests` 61/61, `build-pages-artifact` aprovado (nenhuma restauração de cache, nenhum teste executado, passo "Upload Pages artifact" **pulado**), `deploy` ignorado. Verifica M3, P1 no evento `pull_request` e a correção do Publisher (`0b4a87a`). Não verifica o evento `push` na `main` (envio do artefato, `deploy-pages` encontrando o artefato de outro job), que depende de merge, nem substitui a revisão humana.

Primeira validação remota feita por esse caminho: PR #1 (`feat/runtime-blocks-1-2` → `main`), run [`45249410602`](https://github.com/felipesilv0607-lab/agentes/actions/runs/45249410602), em 2026-11-23 19:29 UTC, concluída com sucesso: no CI Ubuntu, testes de `scripts/` 111/111 (0 falhas, 0 ignorados; inclusive os testes de link simbólico de arquivo, que só são ignorados na execução local no Windows, por falta de privilégio para criar symlinks), verificador de escopo 59/59 e runtime 62/62 (ambos com 0 falhas e 0 ignorados), paridade dos 10 adaptadores, typecheck, build, CSP e `npm audit` (0 vulnerabilidades) sem falhas; `deploy` e envio do artefato do Pages ignorados. Nada foi publicado.

## Publicação

O dashboard demonstrativo é publicado no GitHub Pages. O Pages não permite cabeçalhos HTTP personalizados. Por isso, a CSP do build é entregue por `<meta http-equiv>`, que não suporta `frame-ancestors`. Detalhes e riscos residuais estão em `docs/dashboard-risk-assessment.md`.

## Uso previsto

Hoje: uso legado no Codex (ver "Uso legado com o Codex") e o runtime próprio somente como infraestrutura local de leitura. Quando os Blocos 3 a 6 estiverem implementados, os agentes executarão no runtime próprio, com escrita apenas em workspace isolado, coleta como patch e aprovação humana. Antes de qualquer ação destrutiva, publicação ou alteração sensível, obtenha aprovação humana.

## Próxima etapa

Revisão humana dos Blocos 1 a 4 (já integrados e com CI remoto verde, run `49417035013`), por um revisor humano independente (a `main` está protegida desde 2026-12-14 e exige 1 aprovação, que o autor não pode dar), e merge da PR #1 na `main`. Depois, por decisão humana: criar o repositório público de dados, fazer a primeira publicação manual e passar o site do Pages para o modo PUBLICADO (`docs/public-snapshots.md`). O Bloco 5A (sem execução) está implementado e testado localmente conforme a ADR 0003 (aceita; decisões H1–H6 na seção 13.4; portão Q4 cumprido) e aguarda revisão humana; o Bloco 5B continua bloqueado por A-M3 (adiado por decisão humana) e pelos achados R-01, R-02 e R-03, e a capacidade `model` continua negada pelo Permission Engine.

Pendências que continuam abertas: revisão independente dos Blocos 1 e 2 (aceite humano), teste ponta a ponta do sandbox dos revisores no Codex (F0) e inspeção humana da interface em navegador comum (a inspeção automatizada feita pelo implementador em Edge headless está registrada no ADR 0002).
