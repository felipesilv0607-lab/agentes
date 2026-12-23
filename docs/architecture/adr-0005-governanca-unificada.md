# ADR 0005 — Governança unificada, leitura por permissão e segurança de caminhos (A-M3, R-01, R-02, R-03)

**Status:** **proposta, revisão 2 (2026-12-17)**, não aceita. Por decisão humana de 2026-12-17, a ADR permanece como proposta até a conclusão das correções, dos testes e da revisão final; o aceite (G1) é humano. As diretrizes do mandato de 2026-12-17 ("Adote uma fonte única de governança. Prefira listas explícitas de permissões de escrita. Classifique documentos de arquitetura como governança. Proteja `.github/workflows/**` com autorização por tarefa e revisão de segurança. Restrinja leitura a arquivos autorizados…") orientaram a implementação parcial registrada na seção 5A, que separa o que foi implementado do que continua proposto.
- **Implementado na revisão 2:** P1 (fonte única), P2 (governança ampliada; escrita por lista explícita; `.github/**` restrito) e a parte de P3 que cabe ao motor (lista de leitura negada ampliada).
- **Implementado depois, sem executor (ADR 0006):** universo de leitura = árvore Git do commit-base (P3) e R-03 por construção na exportação e na coleta (P4), no Workspace Manager e no Sandbox Runner.
- **Pendente:** `readScope` por papel (P3), a concessão por tarefa para caminhos restritos (G4) e P5 (`authorize` como ponto único), que dependem do executor.
- Revisão 1 (proposta, mesma data) preservada abaixo; a seção 5 continua como registro das alternativas.
- **Terminologia (nota de 2026-12-19):** "P1" tem dois sentidos neste documento. **P1 (fonte única)** é a proposta da seção 3 ("P1 — Fonte única de governança", decisão G2), citada também no início do documento e na seção 6. **P1 (CI)** é a separação entre o código de teste e o artefato publicado (job `build-pages-artifact`), nome herdado do relatório de 2026-12-18 e usado nas seções 5B e 5C, no plano de conclusão e na matriz de requisitos. Os identificadores foram mantidos para não quebrar referências; onde houver ambiguidade, vale o qualificador.
**Escopo:** análise de impacto e proposta para corrigir A-M3 e R-01–R-03, pré-requisitos de qualquer executor (Bloco 5B, ADR 0004) e de qualquer envio de conteúdo a provedores.
**Relacionado:** ADR 0001 (A-M3; auditoria R-01–R-06), ADR 0003 (seções 12.3 e 12.4; H4 excluiu A-M3/K19), relatório `adr-0003-revisao-tecnica.md` (seção 7, proposta H4), ADR 0004 (proposta, no branch local `docs/adr-0004-execucao-5b`: S4, S8, S9, S12, Z3–Z6), `standards/AI-AGENT-POLICY.md`, `standards/SECURITY-BASELINE.md`.
**Natureza:** redigida pelo mesmo modelo que implementou os Blocos 1–5A. Não é revisão independente e não substitui decisão humana.

Legenda: **[VERIF]** verificado nesta revisão por execução ou leitura do código; **[PROP]** proposto, sem código; **[HIP]** hipótese ainda não testada; **[DEC]** depende de decisão humana.

## 1. Estado verificado (2026-12-17, `feat/block-5a`, base `88bec93`)

| Item | Estado | Evidência |
|---|---|---|
| Executor, Tool Registry, Workspace Manager, Event Engine | **Não existem** no código **[VERIF]** | Nenhum módulo ou símbolo em `apps/`, `packages/`, `scripts/`; ADR 0004 os marca [PROP] |
| Permission Engine | Só decide. Chamadores, todos só para exibição: a prévia do chat no runtime (`apps/runtime/src/chat/chatService.ts:181`) e o chat DEMO do dashboard (`apps/dashboard/src/services/chat/DemoChatProvider.ts`) **[VERIF]** | `grep -rn "evaluate(\|createPermissionEngine"` |
| Isolamento | Fixo em desativado; toda escrita responde `isolation-unavailable` **[VERIF]** | `engine.ts`, `config.ts` |
| Leitura | Permitida por padrão para caminho lexicalmente seguro fora de `READ_DENY_GLOBS` **[VERIF]** | `engine.ts`, caso `read` |
| Validação de caminhos | Só léxica (`paths.ts`, `unsafePathReason`) **[VERIF]** | — |

**Consequência:** hoje A-M3 e R-01–R-03 não têm efeito operacional (nenhuma ação passa pelo motor). Passam a ter efeito no primeiro executor.

## 2. Achados

### G-01 — Três listas de governança divergentes **[VERIF]**

Comparação gerada a partir das fontes (não à mão):

| Caminho | `GOVERNANCE_GLOBS` (motor) | `PROTECTED_PATHS` (verificador de escopo) | `AI-AGENT-POLICY.md` (linha 41) |
|---|---|---|---|
| `**/AGENTS.md`, `**/AGENTS.override.md`, `standards/**`, `.codex/**` | sim | sim | sim |
| `apps/dashboard/src/data/agentCatalog.ts`, `apps/dashboard/src/types/agent.ts` | sim | sim | sim |
| `scripts/agent-catalog.test.mjs`, `scripts/agent-scope-check.mjs`, `scripts/agent-scope-check.test.mjs`, `scripts/security-baseline.test.mjs` | sim | sim | sim |
| `packages/agent-catalog/**` (inclui `agents.json`: os próprios escopos) | sim | — | — |
| `packages/contracts/**` | sim | — | — |
| `apps/runtime/src/permissions/**`, `apps/runtime/src/config.ts`, `apps/runtime/test/permissions.test.ts` | sim | — | — |
| `scripts/agent-adapters.test.mjs`, `scripts/generate-agent-adapters.mjs` | sim | — | — |

A política e o verificador coincidem (10 entradas); o motor tem 17. **Efeito:** no fluxo legado do Codex, o verificador de escopo **não** acusa como violação de governança uma alteração de um agente `workspace-write` em `packages/agent-catalog/agents.json` (escopos dos agentes), em `packages/contracts/**` ou no próprio Permission Engine. Controles compensatórios existentes: `scripts/agent-catalog.test.mjs` fixa a coerência entre `accessMode`, `writeScope` e instruções; a verificação de paridade dos adaptadores falha no CI se o catálogo divergir dos TOMLs; a `main` exige revisão humana (Política A; configuração do GitHub registrada em `docs/roadmap.md`, não verificável a partir do repositório). Gravidade: **média hoje; alta com executor**.

### G-02 — Arquivos sensíveis fora de qualquer lista **[VERIF]**

Avaliação feita com o motor real, instanciado em cópia com `isolationEnabled: true` (hipótese de executor ligado), sobre os arquivos rastreados em `88bec93`. **Pelo menos** 47 arquivos sensíveis não estão em nenhuma lista. A classificação é editorial: o critério foi configuração, dependências, superfícies HTTP/proxy/publicação, armazenamento, gateway, regras de revisão e CI. Ficaram fora da contagem outros arquivos discutíveis, como `apps/runtime/tsconfig.json`, os demais arquivos de `packages/orchestrator/src/` e `apps/runtime/src/{version,state/agentState}.ts`. Os 47 arquivos não estão em nenhuma lista e seriam graváveis por `coordinator` e `developer` (`writeScope ["**"]`):

| Grupo | Arquivos | Outros escritores |
|---|---|---|
| Composição e configuração do runtime | `apps/runtime/src/{app,catalog,main}.ts`, `apps/runtime/package.json`, `apps/runtime/package-lock.json`, `apps/runtime/test/helpers.ts` | — |
| Superfície HTTP, chat, armazenamento, eventos | `apps/runtime/src/http/server.ts`, `apps/runtime/src/chat/*` (6), `apps/runtime/src/storage/unitOfWork.ts`, `apps/runtime/src/tasks/*` (2), `apps/runtime/src/events/eventStore.ts` | — |
| Model Gateway | `apps/runtime/src/models/**` (10) | — |
| Proxy, CSP e bundle do dashboard | `apps/dashboard/proxyGuard.ts`, `apps/dashboard/vite.config.ts`, `apps/dashboard/scripts/check-bundle.mjs`, `apps/dashboard/package.json`, `apps/dashboard/package-lock.json` | — |
| Publisher (fronteira de publicação) | `apps/publisher/src/*` (8), `apps/publisher/package.json` | — |
| Orquestrador | `packages/orchestrator/src/rules.ts` (vocabulário), `plan.ts` (decide revisões obrigatórias), `route.ts`/`normalize.ts`/`index.ts` (termos proibidos, rota), testes de matriz, `packages/orchestrator/package.json`. Revisão 2: o diretório inteiro (`packages/orchestrator/**`) é governança (achado M2 da revisão adversarial) | — |
| CI e atributos do Git | `.github/workflows/deploy.yml`, `.gitattributes`, `.gitignore` | `devops-engineer` (workflows) |
| Teste de contrato | `scripts/contract.test.mjs` | `qa-engineer` |

### G-03 — Leitura permitida por padrão, com lista de bloqueio incompleta **[VERIF]**

Resultado do motor para caminhos candidatos (todos lexicalmente válidos):

| Negados hoje | Permitidos hoje (deveriam ser negados) |
|---|---|
| `.env`, `**/.env.*`, `.ssh/id_rsa`, `.aws/credentials`, `.npmrc`, `secrets.json` | `.ssh/config`, `.git-credentials`, `.pgpass`, `.docker/config.json`, `*.kdbx`, `*.jks`, `.claude/**`, `.gnupg/**`, `.kube/config`, `token.txt` |

Lista de bloqueio nunca é completa (nomes livres como `token.txt`); por isso a proposta é **leitura por permissão** (seção 3, P3).

### G-04 — Comportamento real do sistema de arquivos no Windows (R-03) **[VERIF]**

Ensaio feito em 2026-12-17 nesta máquina (Windows 11 Pro, NTFS, Node 24.15.0, usuário **sem** privilégio de administrador), em diretório temporário fora do repositório:

| Teste | Resultado | Consequência |
|---|---|---|
| Link simbólico de arquivo / de diretório | `EPERM` (sem privilégio nem Modo de Desenvolvedor) | Não depender disso: outro ambiente pode permitir |
| **Junction** para diretório externo | **Criada** sem privilégio; leitura através dela retorna o conteúdo externo; `lstat().isSymbolicLink()` = `true`; `realpath` aponta para fora | Detectável com `lstat`; perigosa se seguida |
| **Hardlink** para arquivo externo | **Criado**; `isSymbolicLink()` = `false`, `nlink` = 2, `realpath` fica **dentro**; escrever nele **altera o arquivo externo** | `realpath` não detecta; só `nlink > 1` |
| `fs.cpSync(..., { recursive: true, verbatimSymlinks: true })` | **Seguiu a junction e copiou o arquivo externo** para a cópia; o hardlink virou arquivo comum com o conteúdo externo | **Cópia da árvore de trabalho não serve para exportar workspace** |
| TOCTOU: validar `realpath`, trocar o diretório por junction, escrever | Validação passou; o arquivo foi gravado **fora** | Validação antes do uso não basta no host |
| `fs.constants.O_NOFOLLOW` | `undefined` no Windows | Não há abertura sem seguir links no Node/Windows |
| Caixa: `standards/p.md` com diretório `Standards` | Mesmo arquivo | Comparações já usam caixa ignorada para governança |
| Nome curto 8.3 (`NOMECO~1.TXT`) | **Habilitado** no volume; resolve para o nome longo | A regra léxica `~N` já recusa |
| Fluxo alternativo `a.txt:s` | Gravado e oculto (tamanho visível 3 bytes) | A regra léxica `:` já recusa |
| Ponto/espaço final (`p.md.`, `p.md `) | Não resolveu para `p.md` neste build | A regra léxica recusa de qualquer forma |
| `nul.txt` | Criado como arquivo comum neste build | A regra léxica recusa de qualquer forma |
| `ſtandards` (U+017F), `K` Kelvin (U+212A) | Não resolveram para `standards` / `k` | Sem alias observado; a governança usa `i` do JS, que só amplia a negação |

### G-05 — Não há barreira comprovada; guarda estática de mudanças acidentais **implementada**

Como nenhuma ação passa pelo motor, qualquer módulo novo do runtime poderia ler arquivos, abrir processos ou acessar a rede sem consultá-lo. **Implementado e testado junto com esta proposta**, sem alterar nenhuma permissão: `apps/runtime/test/ioBoundary.test.ts`, executado pelo `npm test` do runtime e, portanto, pelo CI (`deploy.yml` instala o dashboard antes dos testes do runtime). Usa o compilador e o *type checker* do TypeScript já empregado no typecheck (`apps/dashboard/node_modules/typescript`), não expressões regulares.

- **Grafo de importações:** parte de todos os arquivos de `apps/runtime/src`, segue as importações relativas e analisa todo arquivo alcançado (inclui `packages/{contracts,orchestrator,agent-catalog}/src`). Falham:
  - arquivo fora dessas raízes;
  - extensão diferente de `.ts` (inclui `.d.ts`, `.mts`, `.cts`);
  - caminho cujo `realpath` difere (link, junction, nome curto);
  - especificador relativo com caracteres fora de `[A-Za-z0-9_.-]` por segmento (`%XX`, `#`, `?`), ou cuja resolução como URL (como faz o Node) difere da resolução como caminho;
  - `import x = require(...)`;
  - diretivas `/// <reference>`;
  - qualquer arquivo que não seja `.ts` dentro das raízes (um `package.json` com `"type":"commonjs"` deixaria o código não estrito) e arquivo cujo formato não seja ESM;
  - `@ts-ignore`, `@ts-expect-error` e `@ts-nocheck`.
- **Módulos do Node:** lista **exata de símbolos** por arquivo (por exemplo, `catalog.ts` só `lstatSync`, `readdirSync`, `readFileSync`, `realpathSync`). São proibidos importação de namespace, importação padrão (exceto `node:path`), importação de efeito colateral e reexportação. Importações de tipo são conferidas pela AST. O vínculo importado só pode ser usado como chamada, para que a função não seja repassada a outro arquivo. A única exceção, também em lista exata, é `randomUUID` como padrão injetável em `chatService.ts`.
- **Globais:** todo identificador em posição de valor que tenha **alguma** declaração fora do projeto (ou nenhuma) precisa estar numa lista exata de globais puros. A lista é exata nos dois sentidos: global permitido e não usado também falha. Por arquivo, só:
  - `fetch` em `models/gateway.ts`;
  - `console` nos pontos de entrada de linha de comando;
  - `globalThis` em `packages/contracts/src/events.ts`, e só na forma `(globalThis as ...).URL`.

  Globais permitidos só aparecem em `new`, chamada, `extends`, `instanceof` ou como membro estático de uma lista exata (por exemplo `JSON.parse`, `Buffer.from`), sem escrita; `Error.prepareStackTrace` fica fora. Valor solto só `undefined` e `Number` como argumento de chamada (`.map(Number)`). Um valor que referencia importação só de tipo falha: o tipo some na execução e o global real reaparece.
- **Declarações ambiente** (`declare`, `declare global`, `namespace`/`module`) são proibidas, porque poderiam fazer um global parecer declarado no projeto.
- **Posições de tipo:** só tipos de fato. A expressão de `class X extends <expr>` e as expressões de instanciação (`f<T>`) são analisadas como valor.
- **`process`:** só acesso por ponto a `argv`, `env`, `exitCode`, `once`, `platform`, `stderr`. `stderr` só na forma `process.stderr.write(...)`; `once` só como instrução isolada com ouvinte arrow (o retorno é o próprio `process`; uma `function` receberia `this === process`). Acesso computado ou repasse do objeto falham.
- **`Object`:** só `assign`, `defineProperty`, `entries`, `freeze`, `fromEntries`, `hasOwn`, `is`, `isFrozen`, `keys`, `values`. Sem `getPrototypeOf`, `getOwnPropertyDescriptor(s)` nem repasse.
- **Proibidos:**
  - `import()`;
  - os nomes `constructor` e `__proto__` em qualquer acesso, desestruturação ou chave literal (declarações de construtor de classe são permitidas);
  - `import.meta` além de `url`.
- **Controle negativo dentro do próprio teste:** 48 casos de contorno mais o de `import type, { valor }`, analisados num diretório temporário (inclui uma junction real), precisam ser recusados, cada um pela regra esperada.

**Revisões independentes (2026-12-17), por subagentes isolados e somente leitura:**
1. A **1ª versão**, baseada em expressões regulares, foi contornada por 14 desvios confirmados por execução real. Entre eles:
   - código fora de `src`;
   - `/*` dentro de string apagando código real;
   - `Function` sem `new` e `eval` indireto;
   - `process["getBuiltinModule"]`;
   - `export * as`;
   - `import type, { valor }`.
2. A **2ª versão**, a primeira com AST, foi contornada por 5 desvios confirmados com E/S real (arquivo criado ou conexão TCP recebida):
   - `declare` mascarando globais;
   - expressão em `extends` e expressões de instanciação vistas como tipo;
   - `constructor` por desestruturação e por `getOwnPropertyDescriptor`;
   - a classe `net.Socket` alcançada a partir de `process.stderr`;
   - junction dentro de raiz permitida.

   A mesma revisão apontou ainda `import = require` em `.cts`, sem E/S hoje.
3. A **3ª versão** foi contornada por 2 classes de desvio, ambas de severidade alta e confirmadas com E/S real:
   - `process.once(...)` devolve o próprio `process`;
   - especificadores com `%XX`, `#` ou `%2e%2e`, que a guarda resolve como caminho e o Node como URL. A guarda analisava um arquivo isca e o Node carregava outro.

   Também foi apontado um achado baixo: `globalThis` era aceito além de `.URL`.
4. A **4ª versão** foi contornada por:
   - 2 desvios altos, confirmados com E/S real:
     - `import type { x as process }` com `@ts-expect-error`, em que a guarda via um símbolo do projeto e o Node via o global;
     - `package.json` com `"type":"commonjs"` numa subpasta, que deixa o código não estrito, de modo que `this` vira `globalThis`;
   - 1 desvio médio: repasse de `readFileSync` importado por `catalog.ts` para outro arquivo;
   - 1 desvio baixo: `__proto__`/apelido de `Number` para alcançar `Error.prepareStackTrace`, sem E/S.

A versão atual mata, cada um pela regra esperada, os 14 mutantes da 1ª revisão, os 11 da 2ª, as 5 variantes da 3ª e as 4 provas da 4ª. As sondas da 3ª revisão foram reexecutadas, e a base passa (execução em cópia descartável). Uma sonda continua passando: `super["constru" + "ctor"]`, dentro do limite de chave calculada. `Error.prepareStackTrace`, que nenhuma revisão conseguiu explorar, é recusado por acesso direto, por `__proto__` e por apelido de `Number`. Os fechamentos da 4ª rodada foram verificados reexecutando as provas do revisor, **sem uma 5ª revisão independente**.

**Limites que continuam:**
- acesso computado com chave calculada (`obj["con" + "structor"]`) sobre objetos já existentes não é detectável estaticamente em geral;
- objetos de E/S recebidos por injeção não são rastreados;
- o teste depende do TypeScript instalado pelo dashboard;
- o arquivo de teste não está protegido por governança (ver P2.1);
- revisões adversariais encontraram desvios novos em cada uma das 4 rodadas, inclusive altos na 3ª e na 4ª. A ausência de desvio conhecido não prova ausência de desvio. Por isso, nenhuma liberação de execução pode se apoiar neste teste.

Por isso é **detector de mudanças acidentais e de contornos conhecidos**, não barreira contra código intencionalmente hostil. As contramedidas dinâmicas propostas (P5) **não estão aplicadas**:
- iniciar o runtime com `--disallow-code-generation-from-strings`. Testado pela 2ª revisão: bloqueia o caminho via `Function`/`eval`, mas não `process.getBuiltinModule` nem a classe `Socket`;
- avaliar o modelo de permissões do Node (`--permission`);
- quando houver executor, o teste I27 da ADR 0004.

### G-06 — Restrição embutida em teste de governança **[VERIF]**

`scripts/agent-catalog.test.mjs` exige `writeScope ["**"]` para `workspace-write`. Qualquer lista de permissão para `coordinator`/`developer` (P2, opção B) exige mudar esse teste de governança, o catálogo e os adaptadores gerados.

## 3. Proposta **[PROP]**

### P1 — Fonte única de governança

Um único arquivo de dados versionado, `packages/agent-catalog/governance.json` (LF; já coberto por `packages/agent-catalog/**`), com as listas `governance` (escrita negada) e `readDeny`. O motor (`GOVERNANCE_GLOBS`, `READ_DENY_GLOBS`) e o verificador (`PROTECTED_PATHS`) passam a ler dele; `AI-AGENT-POLICY.md` remete a ele em vez de repetir a lista; um teste garante igualdade e que nenhuma das três fontes tenha cópia própria. Condições de segurança:
- motor e verificador leem a lista **do commit-base ou do snapshot** inicial, nunca da árvore de trabalho; assim, um agente não edita a lista que o avalia;
- o caminho `packages/agent-catalog/governance.json` fica fixo no código do verificador e entra em `PROTECTED_PATHS` (hoje o verificador não cobre `packages/agent-catalog/**`; ver G-01).

Alternativa: manter o motor como fonte e um teste exigir que `PROTECTED_PATHS` ⊇ `GOVERNANCE_GLOBS` e que a política cite cada entrada. Mais simples, mas mantém três textos.

### P2 — Escrita (R-01): negada por padrão, permitida só por lista explícita

1. **Ampliar a governança** com os grupos de G-02 (inclui os da proposta H4 do relatório da revisão 6) e com `**/.env*`, `**/.npmrc`, `.claude/**`, `**/package.json`, `**/package-lock.json`, `.gitattributes`, `.gitignore`, `apps/runtime/test/helpers.ts`, `apps/runtime/test/ioBoundary.test.ts` (guarda de G-05; um agente não pode afrouxá-la no mesmo commit em que adiciona E/S), `scripts/contract.test.mjs`. `.github/workflows/**` depende de Z6/G4 abaixo.
2. **Escopo de `coordinator` e `developer`** **[DEC]**:
   - **A:** manter `["**"]`, com a governança ampliada como lista de negação. Escrita continua permitida por padrão fora da governança.
   - **B (recomendada):** lista de permissão explícita, por exemplo `apps/*/src/**`, `apps/*/test/**`, `packages/orchestrator/src/**`, `packages/orchestrator/test/**`, `README.md`, `docs/**`, sempre menos a governança. Atende ao requisito "permitir somente caminhos expressamente autorizados"; exige mudar `agent-catalog.test.mjs`, `agents.json` e adaptadores (G-06).
3. Uma permissão nunca se transfere: a decisão é sempre `evaluate(agentId, ação)` com o agente da tarefa aprovada (ADR 0004, S1–S3); o executor não aceita `agentId` vindo do conteúdo da tarefa.

### P3 — Leitura (R-02): negada por padrão fora da árvore rastreada e da lista do papel

1. **Universo de leitura = árvore Git do commit-base**, nunca a árvore de trabalho: arquivos não rastreados ou ignorados (`.env` local, `node_modules`, `dist`, chaves soltas) nunca são legíveis.
2. Dentro desse universo, `readDeny` ampliada (G-03) **e** lista de permissão por papel (`readScope` no catálogo; padrão proposto para a primeira versão: todos os papéis leem a árvore rastreada menos `readDeny`. Esse padrão ainda é permissivo **dentro** do universo rastreado; a decisão G5 pode fixar listas menores por papel; papéis podem ser restringidos depois).
3. **Fluxo de dados:** um agente só recebe, ou envia ao Model Gateway, conteúdo que passou pela decisão de leitura **da mesma tarefa aprovada**; saída de um agente só chega a outro como changeset revisado; nada vai a provedores antes de Z9 da ADR 0004 e de varredura de segredos.

### P4 — Caminhos (R-03) resolvidos por construção, não por validação no host

Com base em G-04:

1. **Exportação a partir dos objetos Git** do commit-base, com `git ls-tree -r -z` + `git cat-file --batch` e configuração neutra: sem filtros (`filter.*`), sem `export-subst`, sem LFS e sem `checkout`/`archive`, que aplicam atributos. Nunca com `cpSync` da árvore de trabalho: elimina junctions, hardlinks, fluxos alternativos e arquivos não rastreados na origem. Entradas de árvore com modo `120000` (link) ou `160000` (submódulo) são recusadas; cada caminho passa por `unsafePathReason`.
2. **Workspace em sistema de arquivos sob controle do runtime**, de preferência dentro da VM/contêiner (volume Linux) e não montado do NTFS, porque o Node no Windows não oferece `O_NOFOLLOW` **[HIP]** até I05–I10.
3. **Coleta só com o agente parado** (contêiner encerrado): sem processo concorrente não há troca durante a coleta; cada entrada por `lstat`, recusando link, junction, `nlink > 1`, arquivo especial, nome inseguro, mudança de modo e binário (S12).
4. **Aplicação** só por ação humana com `git apply --check` numa branch nova (S11); o comportamento do `git apply` com caminhos que atravessam links precisa ser confirmado por teste **[HIP]**.
5. O runtime **nunca** grava em caminho dentro de diretório gravável pelo agente enquanto o agente executa.

### P5 — Permission Engine como barreira efetiva

Um único ponto de decisão (`authorize`) no Execution Coordinator/Tool Gateway da ADR 0004; toda ferramenta registrada declara a ação correspondente (`read`, `write`, `execute`, `network`, `model`) e não tem acesso direto a `fs`, processos ou rede fora do contêiner. Guardas:
- o teste estático de G-05, já ativo, detecta mudanças acidentais e contornos conhecidos; não é barreira contra código hostil;
- contramedidas dinâmicas propostas: runtime iniciado com `--disallow-code-generation-from-strings` (bloqueia `eval`/`Function` mesmo por acesso computado) e avaliação do modelo de permissões do Node (`--permission`, com leitura do sistema de arquivos liberada só onde necessário);
- quando houver executor, o teste dinâmico I27.

## 4. Matriz de permissões: atual × proposta

| Agente | Atual (`accessMode` / `writeScope`) | Proposta | Impacto |
|---|---|---|---|
| coordinator | `workspace-write` / `**` | A: `**` menos governança ampliada; **B:** lista explícita (P2) | Perde escrita em configuração, CI, dependências, superfícies de segurança; B também em áreas não listadas |
| developer | `workspace-write` / `**` | Igual ao coordinator | Idem |
| qa-engineer | `tests-only` / `scripts/**/*.test.mjs` (menos 3), `scripts/fixtures/**`, `apps/dashboard/src/**/*.test.ts(x)` | Z5: incluir `apps/*/test/**` menos testes de governança e `helpers.ts` | **Amplia** escrita (testes reais ficam em `apps/*/test`); perde `scripts/contract.test.mjs` |
| devops-engineer | `ci-cd-without-publish` / `.github/workflows/**` | Z6: manter, com revisão de segurança e aprovação humana por tarefa; ou proteger e deixar o papel sem escrita | Ver G4 |
| documentation-engineer | `docs-only` / `README.md`, `docs/**` | Sem mudança; `docs/architecture/**` (ADRs) pode virar governança **[DEC]** | Possível perda de escrita em ADRs |
| code-reviewer, security-reviewer, architect, accessibility-ux-reviewer | `read-only` | Sem escrita; leitura restrita à árvore rastreada menos `readDeny` | Leitura menor (P3) |

Todos: `publish`, `execute`, `network` e `model` continuam negados pelo motor até decisão própria.

## 5. Decisões humanas pendentes

| ID | Decisão | Alternativas | Recomendação |
|---|---|---|---|
| G1 | Aceitar esta ADR | aceitar / pedir revisão / adiar | Revisar junto com a ADR 0004 (Z1, Z3–Z6) |
| G2 | Fonte única (P1) | arquivo único / motor como fonte + teste | Arquivo único |
| G3 | Escopo de escrita de coordinator/developer (P2) | A / B | B |
| G4 | `.github/workflows/**` (Z6) | governança total / escopo do devops com revisão e aprovação por tarefa | Escopo do devops + revisão de segurança obrigatória + aprovação por tarefa. Escrever em workflow equivale a executar código com o `GITHUB_TOKEN` e as permissões de deploy depois do merge |
| G5 | Leitura (P3) | lista de bloqueio ampliada / árvore rastreada + bloqueio + `readScope` | Árvore rastreada + bloqueio + `readScope` |
| G6 | Autorizar a mudança dos arquivos de governança necessários (`engine.ts`, `paths.ts`, `permissions.test.ts`, `agents.json`, adaptadores, `agent-catalog.test.mjs`, `agent-scope-check.mjs`, `ioBoundary.test.ts` (entrada na governança), `AI-AGENT-POLICY.md`) | autorizar por etapa / tudo de uma vez | Por etapa: P1 → P2/P3 → P4 com o Workspace Manager |
| G7 | `docs/architecture/**` como governança | sim / não | Sim (decisões humanas registradas não devem ser editadas por agente) |

## 5A. Decisões registradas (2026-12-17) e estado de implementação

| ID | Decisão | Estado |
|---|---|---|
| G1 | Aceite da ADR | **PENDENTE** (decisão humana de 2026-12-17: manter como proposta até a revisão final) |
| G2 | Fonte única: `packages/agent-catalog/src/governance.ts`. O bloco JSON é lido como dado pelo verificador de escopo **do commit-base** e unido a um piso fixo; o Permission Engine (runtime e chat DEMO do dashboard) importa as listas; a política remete ao arquivo | **IMPLEMENTADO e TESTADO** localmente (`scripts/governance.test.mjs`, `agent-scope-check.test.mjs`); os dois testes entram no CI nesta revisão (achado M3), ainda não executados no CI remoto; distribuição final dos dois testes entre os jobs: seção 5B, M3 |
| G3 | B: `coordinator` e `developer` com lista explícita (`apps/dashboard/src/**`, `apps/runtime/src/**`, `apps/runtime/test/**`, `README.md`, `docs/**`; `packages/orchestrator/**` retirado por decisão humana de 2026-12-17), sempre menos governança e caminhos restritos. Os dois têm o mesmo escopo, como na matriz da seção 4 | **IMPLEMENTADO e TESTADO** (catálogo, adaptadores, política, matriz efetiva). **RATIFICADA documentalmente em 2026-12-18** (autorização humana condicionada à verificação, que passou; ver seção 5B). A ratificação não autoriza caminho novo |
| G4 | `.github/**` é caminho restrito (`restrictedWrite`): o motor nega com `restricted-path` até existir concessão explícita da tarefa aprovada (Approval Service, Fase E) e revisão de segurança obrigatória | **IMPLEMENTADO** (negação); concessão **PENDENTE**. Divergência registrada (revisão de 2026-12-17, rodada 3): no verificador de escopo do fluxo legado, a mesma alteração dentro do escopo do `devops-engineer` sai com código 0 e só marca `securityReview`. **Decisão humana de 2026-12-17:** alteração em caminho restrito **sem concessão** é **violação (código 1)**; o código 3 só poderá existir quando houver concessão válida, registrada e **consumida** no snapshot. **IMPLEMENTADO e TESTADO** (autorizado em 2026-12-17): violação com código 1 no verificador; `EXIT_GRANTED_REVIEW = 3` reservado e inalcançável; snapshot com `grants` recusado (código 2); motor e verificador concordam (teste) |
| G5 | Leitura: árvore Git do commit-base + `readDeny` ampliada + `readScope` por papel | `readDeny` **IMPLEMENTADA**; universo de leitura pela árvore Git **IMPLEMENTADO e TESTADO** no Workspace Manager (ADR 0006, D9), sem executor; `readScope` por papel **PENDENTE** (o catálogo não tem o campo) |
| G6 | Mudança dos arquivos de governança autorizada pelo mandato, por etapa e com revisão | **Em uso** nesta revisão |
| G7 | `docs/architecture/**` é governança | **IMPLEMENTADO**; **confirmado por decisão humana de 2026-12-17**: o `documentation-engineer` não escreve em `docs/architecture/**` |
| G8 | `**/.lfsconfig` (pode redirecionar downloads do Git LFS) e `**/.husky/**` (ganchos instalados por `prepare`) na governança | **Diretriz aprovada em 2026-12-17**; padrões exatos testados nos dois casadores (motor e verificador: 16 casos, 0 divergências; nenhum arquivo do repositório casa hoje). **IMPLEMENTADO e TESTADO** (autorizado em 2026-12-17): os 16 casos são regressão nos dois casadores (`scripts/governance.test.mjs`) |

**Consequência para o fluxo legado do Codex:** o verificador de escopo passa a tratar como violação qualquer alteração em arquivo da lista ampliada, inclusive para `developer` e `coordinator`. O snapshot (versão 3) grava a lista efetiva e o SHA-256 de `governance.ts` no commit-base.

### Revisão adversarial independente da revisão 2 (2026-12-17)

Revisão por subagente (não equivale a revisão humana): nenhum achado crítico ou alto; 3 médios e 6 baixos; 8 tratados antes do commit e 1 (L6) mantido como risco pendente, **não aceito**. *(Redação corrigida em 2026-12-19, achado F4: o texto anterior dizia "aceito como risco pendente", mas nunca houve aceite humano de L6; a situação vigente está na seção 5B: "PENDENTE, não aceito".)*

| Achado | Correção |
|---|---|
| M1 — `node_modules` aninhado em pasta gravável sombreia dependências e é ignorado pelo Git | `**/node_modules/**` na governança |
| M2 — revisões obrigatórias e detecção de publicação proibida em arquivos graváveis do orquestrador | `packages/orchestrator/**` na governança; retirado do escopo de `coordinator`/`developer` (decisão humana) |
| M3 — testes da fonte única fora do CI | `scripts/governance.test.mjs` e `scripts/agent-scope-check.test.mjs` acrescentados ao passo de testes do workflow (alteração em caminho restrito, sob esta revisão). **Não executado no CI remoto** (commit `a27c1b1` não enviado). Efeito colateral: os testes do verificador passavam a bloquear o deploy em `push`, contrariando o comentário do job `scope-checker-tests`. **Resolvido em 2026-12-18** (autorização humana): `governance.test.mjs` fica no `verify-and-build`; a duplicata `agent-scope-check.test.mjs` saiu desse job e roda só no job `scope-checker-tests`, que continua check obrigatório da `main`. **IMPLEMENTADO localmente; NÃO VERIFICADO REMOTAMENTE** |
| L1 — instruções de assistentes aninhadas | `**/CLAUDE.local.md`, `**/GEMINI.md`, `**/.cursorrules`, `**/.mcp.json`, `**/.claude/**`, `**/.codex/**`, `**/.cursor/**`, `**/.vscode/**` |
| L2 — `restrictedWrite` ignorado pelo verificador | O snapshot grava `restrictedPaths`; alteração em caminho restrito era **revisão de segurança obrigatória** com código 0 e passou a ser **violação (código 1)** pela decisão G4 de 2026-12-17 |
| L3 — padrão do verificador falhava aberto | `checkScope` e `assertTrustedWorkspace` exigem as listas; teste do qa corrigido |
| L4 — chave JSON repetida aceita | Comparação canônica do bloco; chave repetida é recusada |
| L5 — teste de A-M3 permissivo | Toda oração que diga "corrigido" precisa citar executor/efeito operacional |
| L6 — testes graváveis executam código | **Pendente, não aceito**: depende do sandbox (Bloco 6) e de P1 (CI) verificado remotamente; aceite só por decisão humana expressa. *(Redação corrigida em 2026-12-19, F4; o texto anterior dizia "Risco aceito por papel, pendente".)* |

### Rodada 3 de revisão (2026-12-17, subagentes isolados somente leitura; não equivale a revisão humana)

Revisão de código e revisão adversarial de segurança sobre as alterações não commitadas (governança, catálogo, Workspace Manager, Sandbox Runner, Approval Service). Nenhum achado crítico. Tratamento:

| Achado | Severidade | Tratamento |
|---|---|---|
| Testes novos de sandbox, workspace e aprovação fora da governança (graváveis por `developer`/`coordinator`) | Média | `apps/runtime/test/approval.test.ts`, `sandbox*.ts` e `workspace.test.ts` na governança |
| `.gitattributes` aninhado esconde diff da revisão humana (`-diff`, `linguist-generated`) | Média | `**/.gitattributes`, `**/.gitignore` e `**/.gitmodules` na governança |
| Motor × verificador divergem em `.github/**` | Média | Registrado em G4; **decisão humana pendente** |
| README e ADRs contraditórios (tabela de papéis, P3, contagem de achados, CI) | Média/Baixa | Corrigidos |
| Comentário de `types/agent.ts` e lista de testes de governança na política desatualizados | Baixa | Corrigidos |
| `governance.ts` ausente/corrompido no commit-base sem teste de integração | Baixa | Teste acrescentado em `agent-scope-check.test.mjs` |
| `governanceSha256`/`catalogSha256` gravados e nunca conferidos | Informativa | Mantidos como registro (o conteúdo vem do commit-base, que é conferido) |
| Dobra de caixa Unicode (`ſ`, `K`) escapando da governança | Baixa (plausível) | **Refutado nesta máquina**: NTFS criou `permissions.txt` e `permiſſions.txt` como arquivos distintos; o Git só dobra caixa ASCII |

Achados do Sandbox Runner, do changeset e do Approval Service: ADR 0006, seção 7.

## 5B. Consolidação de 2026-12-18 (mandato de conclusão da fase de segurança e governança)

A ADR **continua proposta** (G1 pendente). Esta seção registra o estado de cada decisão depois do mandato de 2026-12-18. Legenda: IMPLEMENTADO (código existe), TESTADO (teste automatizado com evidência local), VERIFICADO (conferido por procedimento reproduzível), DOCUMENTADO, PENDENTE. "Local" nunca significa CI remoto.

| ID | Estado em 2026-12-18 |
|---|---|
| G3 | **RATIFICADA documentalmente.** Verificação reproduzível com o código real, nas duas camadas: Permission Engine (`evaluate(id, write)`) e verificador de escopo (`checkScope` com as listas efetivas da fonte única), sobre os 231 arquivos rastreados em `6424d68`. Resultado: `coordinator` e `developer` com **exatamente os mesmos 65 caminhos** do relatório de 2026-12-17 nas duas camadas; os 13 arquivos rastreados de `packages/orchestrator/**` negados nas duas camadas; arquivos **novos** no orquestrador (`src/novo.ts`, `test/novo.test.ts`, `x/y.ts`) negados nas duas camadas. Nenhuma permissão foi ampliada. A ratificação não autoriza caminho novo |
| G4 | **IMPLEMENTADO e TESTADO** (sem mudança nesta etapa): restrito sem concessão = violação (código 1); código 3 reservado e inalcançável |
| G5 | **PENDENTE** (decisão humana de 2026-12-17: matriz exata dos nove agentes). Nada foi alterado em `readScope`, catálogo, adaptadores ou Permission Engine. Ver "G5 — situação" abaixo |
| G7 | **IMPLEMENTADO e confirmado** (decisão humana de 2026-12-17) |
| G8 | **IMPLEMENTADO e TESTADO** (16 casos nos dois casadores) |
| M3 | **IMPLEMENTADO localmente; NÃO VERIFICADO REMOTAMENTE**: `governance.test.mjs` no `verify-and-build`; `agent-scope-check.test.mjs` só no job `scope-checker-tests` (sem duplicata); checks obrigatórios inalterados |
| P1 (CI) | **IMPLEMENTADO localmente; NÃO VERIFICADO REMOTAMENTE**: o job `verify-and-build` (check obrigatório, nome mantido) executa testes, typecheck, auditorias e builds de verificação e não envia artefato; o job novo `build-pages-artifact` (`needs: verify-and-build`) usa runner novo, checkout limpo do mesmo commit, `setup-node` sem cache, `npm ci` sem executar testes, build, CSP e `check-bundle`, e envia o artefato só fora de `pull_request`; `deploy` depende dos dois jobs. Permissões não mudaram (workflow `contents: read`; `deploy` com `pages: write`/`id-token: write`). Sem `--ignore-scripts`: o `esbuild` tem script de instalação e não foi demonstrado que o build dispensa esse script. Sintaxe conferida só por verificação estrutural local (sem `actionlint` nem parser YAML disponíveis; instalação não autorizada) |
| P2 (CODEOWNERS) | **DOCUMENTADO como proposta; não aplicado.** Ver "P2 — CODEOWNERS" abaixo |
| Z5 | **PENDENTE**: escrita do `qa-engineer` não ampliada. Depende de P1 verificado remotamente e de decisão sobre L6 |
| Z6 | **Mantido sem concessão**: `devops-engineer` continua com `.github/workflows/**` no escopo, mas toda escrita em `.github/**` é negada (`restricted-path`) até existir concessão por tarefa (A4/Approval Service com rota), que **não existe**. Efeito: o devops não entrega nada no fluxo legado |
| L6 | **PENDENTE, não aceito.** Ver "Z5 e L6 — isolamento do CI" abaixo |

### G5 — situação (pendente; nada aplicado)

- Hoje **todos os nove agentes** leem toda a árvore rastreada (o catálogo não tem `readScope`); só `readDeny` restringe. O Workspace Manager já limita o universo à árvore Git do commit-base (D9 da ADR 0006), mas ele não tem chamador.
- Na matriz proposta em 2026-12-17 (evidência fora do repositório, não aplicada), **cinco agentes ficariam com `**`**: `coordinator`, `architect`, `code-reviewer`, `security-reviewer` e `qa-engineer`. Restringiriam: `developer` (219 de 231; sem `.github/**` e sem `packages/orchestrator/**`), `documentation-engineer` (215), `accessibility-ux-reviewer` (129) e `devops-engineer` (83).
- **Riscos da leitura ampla:** tudo o que um agente lê pode ir parar no contexto do modelo e, com provedor externo, sair da máquina; instruções maliciosas em arquivos lidos (injeção indireta) alcançam mais papéis; um agente comprometido mapeia todas as defesas (governança, testes de segurança, sandbox).
- **Ganho e perda por alternativa:** (a) manter `**` para todos: contexto máximo, nenhuma redução de exposição; (b) matriz por papel (proposta): reduz a exposição dos quatro papéis restritos, mas o `devops-engineer` perde o código-fonte (pode errar em CI que depende do build) e o `accessibility-ux-reviewer` perde o runtime (não vê contratos de dados reais); os cinco com `**` não ganham nada; (c) escopo **por tarefa** (concedido junto com a aprovação da tarefa): menor exposição e contexto sob medida, mas exige Tool Registry, Approval Service com rota e o fluxo A4, que não existem.
- **Dependência:** qualquer alternativa só vira barreira quando a leitura passar pelo Tool Registry e pelo Permission Engine em toda ação (I27). Até lá, `readScope` seria só declarativo. Nenhum conteúdo privado foi enviado a provedor externo para esta análise.

### P2 — CODEOWNERS (proposta; não aplicada)

- Rascunho gerado da fonte única (`GOVERNANCE_GLOBS` + `RESTRICTED_WRITE_GLOBS`) mais testes e scripts: **72 padrões**, todos com o único revisor humano. Regenerado em 2026-12-18 a partir da governança atual: **idêntico** ao rascunho de 2026-12-17.
- Cobertura sobre os 231 arquivos rastreados da árvore `6424d68`: 176 com dono; 55 sem dono: os 54 arquivos de código de produto e documentação graváveis por `coordinator`/`developer` (44 em `apps/dashboard/src/**`, `apps/runtime/src/state/agentState.ts`, `apps/runtime/src/version.ts`, 7 documentos em `docs/` e `README.md`) mais **`apps/dashboard/vercel.json`** (configuração de deploy, não gravável por agente, sem dono no rascunho: **decisão pendente** se deve ganhar linha). Nenhum arquivo de governança, teste, script ou CI fica sem dono. Com `apps/runtime/test/governanceCatalog.test.ts` commitado, passam a ser 232 rastreados, 177 com dono e 19 padrões sem arquivo.
- **Padrões excessivos (preventivos):** 20 padrões não casam nenhum arquivo rastreado hoje (por exemplo `**/CLAUDE.md`, `**/.mcp.json`, `**/.husky/**`, `**/node_modules/**`, `/apps/runtime/src/execution/`, `/apps/runtime/src/tools/`); mantidos porque protegem a criação desses arquivos. `**/node_modules/**` é ignorado pelo `.gitignore` e só entraria com `git add -f`.
- **Padrões ausentes:** nenhum em relação à governança. A seção "Testes" (`/apps/*/test/`, `/packages/*/test/`, `*.test.ts(x)` do dashboard) e `/scripts/` vão além da governança de propósito (L6).
- **Ordem:** no CODEOWNERS a última regra que casa prevalece. Com um único dono isso não importa; com dois revisores, as regras gerais (`/scripts/`) devem vir antes das específicas, ou cada linha deve listar todos os donos.
- **Por que não ativar agora:** só existe um revisor humano, e ele é o autor dos PRs. O GitHub não aceita aprovação do próprio autor; com "Require review from Code Owners" ligado, todo PR que tocasse um desses 176 arquivos ficaria impossível de integrar. A proteção da `main` **não foi alterada** e a opção **não foi ativada**.
- **Evolução proposta:** (1) agora: nenhum arquivo `.github/CODEOWNERS` com efeito de exigência; se for criado, é **informativo** e não pode ser apresentado como proteção exigida pelo GitHub; (2) quando existir um segundo revisor humano com acesso de escrita: CODEOWNERS com os dois donos (ou uma equipe) nas linhas de governança, CI, testes e scripts; ativar "Require review from Code Owners" mantendo 1 aprovação; comprovar num PR de teste que alteração em governança não integra sem aprovação de dono; (3) revisão de IA nunca conta como revisão humana.

### Z5 e L6 — isolamento do CI (P1 implementado localmente; L6 continua pendente)

- **Isolamento do código de teste:** o código de teste (`scripts/*.test.mjs`, `apps/*/test/**`, testes do dashboard e do orquestrador) roda só em `verify-and-build` e `scope-checker-tests`. O artefato publicado é construído em `build-pages-artifact`, outro runner (máquina nova), checkout limpo do mesmo commit, sem cache restaurado, sem executar testes. Um teste malicioso que altere `node_modules`, `dist/` ou o cache do runner de testes não alcança o runner do artefato. Limite: `build-pages-artifact` executa `npm ci` (scripts de instalação das dependências do lockfile, por exemplo `esbuild`), o `vite.config.ts` e `apps/dashboard/scripts/check-bundle.mjs`, todos arquivos de governança.
- **Permissões por job:** `verify-and-build`, `scope-checker-tests` e `build-pages-artifact`: `contents: read` (herdado do workflow), checkout com `persist-credentials: false`, sem segredos. `build-pages-artifact` envia o artefato com o token de execução do runner (`ACTIONS_RUNTIME_TOKEN`, não as permissões do `GITHUB_TOKEN`), só fora de `pull_request`. `deploy`: `pages: write` e `id-token: write`, só em `push`/`workflow_dispatch` na `main`, environment `github-pages`, verificação de HEAD atual da `main`; não executa código do repositório (só `git ls-remote` e a action de deploy).
- **Contribuições externas:** em PR de fork o GitHub fornece token só leitura e não expõe segredos; o workflow usa `pull_request` (nunca `pull_request_target`); `deploy` e envio do artefato são excluídos em `pull_request`. A execução de workflows de forks depende da configuração do repositório (aprovação para colaboradores externos), **não verificada** nesta etapa.
- **Revisão humana:** a `main` exige PR com 1 aprovação, checks `verify-and-build` e `scope-checker-tests`, sem bypass de administrador (Política A). Testes e scripts alterados só entram depois dessa revisão; não há revisor humano disponível além do autor (PR #1 bloqueada).
- **Risco residual:** (1) um teste malicioso aprovado na revisão ainda roda com `contents: read` no runner de testes e pode tentar exfiltrar o que o runner vê (o repositório é público; não há segredos no job); (2) o artefato depende de dependências do lockfile e de arquivos de governança executados no build; (3) cache do npm no job de testes (escopo por ref no GitHub); (4) **armazenamento de artefatos compartilhado pela execução** (revisão independente de 2026-12-18, plausível, não provado): um teste malicioso no runner de testes com privilégio de administrador poderia obter o token de execução do runner e criar um artefato `github-pages` antes do envio legítimo (o envio falha por nome duplicado e nada é publicado: negação de serviço) ou, se o serviço permitir apagar artefatos entre jobs, trocá-lo antes do `deploy`. Mitigação parcial proposta, não implementada: hash do artefato como saída de `build-pages-artifact`, conferido no `deploy`; mitigação forte: workflow separado para publicação; (5) `build-pages-artifact` não é check obrigatório (exige mudança humana na proteção); (6) nenhum teste automatizado guarda a estrutura do workflow (proposta: teste estrutural em `scripts/governance.test.mjs`, não implementado); (7) nada disso foi executado no CI remoto. **L6 não foi aceito** e exige decisão humana específica depois de P1 verificado remotamente; Z5 (ampliar escrita do `qa-engineer`) continua bloqueado até lá.

## 5C. Atualização de 2026-12-18 (dependência do dashboard e evidências)

A ADR **continua proposta** (G1 pendente); nada desta seção é aceite. Registra fatos posteriores à seção 5B.

| Item | Estado | Evidência |
|---|---|---|
| Vite 6.4.5 → **6.4.6** (`apps/dashboard`) | **IMPLEMENTADO e TESTADO** localmente (autorização humana de 2026-12-18), commit local `c595921` | Só `apps/dashboard/package.json` (`^6.0.0` → `^6.4.6`) e a entrada `node_modules/vite` do `package-lock.json`; dependências do Vite 6.4.6 idênticas às da 6.4.5 (nenhuma transitiva mudou); `integrity` do lock igual ao do registro; `npm ci --offline` limpo |
| GHSA-p4f5-76q4-ffq7 (crítica; servidor de desenvolvimento do Vite exposto em rede) | **Eliminada localmente** | `npm audit`: 0 vulnerabilidades no dashboard e no runtime. Exposição antes da correção: servidor de desenvolvimento só em loopback por padrão e o modo runtime recusa `--host`; o artefato publicado é estático. O passo "Dependency audit" do CI remoto **teria falhado** sem a correção |
| Réplica local do CI | **TESTADO** (23/23) sobre `c595921` | 19 etapas do `verify-and-build` + 4 de `build-pages-artifact` simulado em extração nova: scripts 166 aprovados + 2 pulados; scope-check 61; orquestrador 284; runtime 220 + 1 pulado; publisher 30; dashboard 77; typechecks, builds DEMO e PUBLICADO, CSP e `check-bundle`. Desvio da réplica: `node_modules` copiado em vez de `npm ci`, sem `npm audit` (rodado à parte) |
| `test:sandbox` (política da ADR 0006) | **TESTADO** 13/13 | 2026-12-18T23:36:14Z, Docker 29.9.2, imagem fixada por digest, sem pull |
| G3 | **RATIFICADA** (5B); reverificada após `c595921`: 65/65 nas duas camadas, orquestrador negado | Script de verificação com o Permission Engine e o verificador reais |
| M3 e P1 | **IMPLEMENTADOS localmente** (`a1b12ba`); **NÃO VERIFICADOS REMOTAMENTE** | A última execução remota do workflow é de 2026-12-15 (PR #1, anterior a M3/P1) |
| G5, Z5, L6 | **PENDENTES** (sem mudança; ver 5B) | — |

**Riscos residuais (sem mudança de estado):** corrida de três trocas no catálogo (Baixa; ADR 0006, seção 8); armazenamento de artefatos compartilhado pela execução do CI (plausível; 5B); `build-pages-artifact` não é check obrigatório; nenhum teste automatizado guarda a estrutura do workflow; leitura ampla dos nove agentes (G5).

**Pendências de validação no CI remoto:** M3, P1 (job graph, envio do artefato só fora de `pull_request`, `deploy-pages` encontrando o artefato de outro job), `npm audit` com o Vite 6.4.6 no Ubuntu, testes de link simbólico de arquivo (pulados no Windows) e o arquivo novo `governanceCatalog.test.ts` em Linux. Dependem de revisor humano e de autorização de push.

## 5D. Validação no CI remoto (2026-12-19)

Push de `feat/block-5a` e PR #3 em rascunho para a `main`, autorizados expressamente (a PR #1 não foi alterada; nenhuma ADR foi aceita). As linhas "NÃO VERIFICADO REMOTAMENTE" das tabelas das seções 5B e 5C e a lista de pendências acima ficam como registro do estado anterior; a situação vigente é a desta seção.

| Item | Situação | Evidência |
|---|---|---|
| M3 | **VERIFICADO no CI remoto** | Run [`50422576393`](https://github.com/felipesilv0607-lab/agentes/actions/runs/50422576393): `verify-and-build` não executa `agent-scope-check.test.mjs`; `scope-checker-tests` 61/61 |
| P1 (CI), evento `pull_request` | **VERIFICADO no CI remoto** | `build-pages-artifact` depois de `verify-and-build`, sem restauração de cache, sem testes; "Upload Pages artifact" pulado; `deploy` ignorado |
| P1 (CI), evento `push` na `main` | **PENDENTE** | Envio do artefato e `deploy-pages` encontrando o artefato de outro job só ocorrem depois de merge (exige revisor humano) |
| `npm audit` com Vite 6.4.6 no Ubuntu | **VERIFICADO** | 0 vulnerabilidades no dashboard e no runtime |
| Links simbólicos de arquivo e `governanceCatalog.test.ts` em Linux | **VERIFICADOS** | scripts 168/168 e runtime 221/221 com 0 pulados (no Windows: 166 + 2 e 220 + 1) |
| Publisher (RV-B-L1, `0b4a87a`) | **VERIFICADO** | publisher 50/50 |
| `build-pages-artifact` como check obrigatório | **PENDENTE** (decisão humana) | Proteção da `main` inalterada: checks `verify-and-build` e `scope-checker-tests` |

Resumo da execução: PR #3 (rascunho, `feat/block-5a` → `main`, commit `ba1aa10`), evento `pull_request`, 2026-12-19 01:03–01:05 UTC, **sucesso**: `verify-and-build` aprovado (scripts 168/168, runtime 221/221, orquestrador 284/284, publisher 50/50, dashboard 77/77, **0 pulados**: os testes de link simbólico de arquivo rodaram no Ubuntu; `npm audit` 0 no dashboard e no runtime; Vite 6.4.6; sem `agent-scope-check.test.mjs`), `scope-checker-tests` 61/61, `build-pages-artifact` aprovado (nenhuma restauração de cache, nenhum teste executado, passo "Upload Pages artifact" **pulado**), `deploy` ignorado.

**Efeito nas decisões:** o pré-requisito "P1 verificado no CI remoto" de Z5 e L6 está cumprido **para o evento `pull_request`**; isso **não** decide Z5 nem L6 (continuam pendentes, L6 não aceito) e não supre o segundo revisor humano. Os riscos residuais (1)–(7) da seção 5B continuam, exceto o item (7), que passa a valer só para o evento `push` na `main`.

## 6. Testes previstos quando aprovado

- Para cada categoria de caminho (governança, configuração, segredo, contrato, CI, código, teste, documentação, fora da árvore): casos positivos e negativos por agente, inclusive caixa, nomes curtos, `:`, ponto final e Unicode.
- Igualdade das três fontes (P1) e ausência de cópias.
- Leitura: arquivo não rastreado, ignorado, segredo rastreado por engano, caminho fora da árvore.
- R-03 (com o Workspace Manager): os casos de G-04 automatizados como I05–I10, mais modo `120000`/`160000` na árvore Git.
- Nenhuma ação sem decisão (estático: G-05, ativo; dinâmico: I27).

## 7. Fora do escopo desta revisão

Revisão 1 (texto original): nenhuma permissão, lista, política, catálogo ou adaptador foi alterado. Docker não foi iniciado. Nenhum executor foi criado.
