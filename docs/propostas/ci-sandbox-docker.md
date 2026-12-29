> **Estado: PROPOSTA, NÃO APLICADA.** `.github/**` é escrita restrita (G4): aplicar exige decisão
> e revisão humanas. Atualização de 2026-12-23 (Adendo 4): o `test:sandbox` passou a incluir
> `loopContainer.docker.ts` (laço em contêiner); o digest agora vem da fonte única
> `apps/runtime/test/fixtures/sandboxImage.ts` (um teste unitário garante que nenhum outro
> arquivo de teste tem digest literal), e o patch versionado é `docs/propostas/ci-sandbox-docker.patch`
> (`git apply --check` rc=0 em `feat/block-5b`). Os contêineres do laço também levam o rótulo
> `agentes.sandbox=1`, então a limpeza do job os alcança. As referências a caminhos temporários
> abaixo são do rascunho original.

# Proposta: job opcional de Docker real no CI (`sandbox-docker-tests`)

Análise e proposta feitas por IA (subagente de CI/CD). Não é revisão humana. Nada foi aplicado ao repositório: `.github/**` é caminho de escrita restrita (`restrictedWrite` em `packages/agent-catalog/src/governance.ts`, decisão G4) e a alteração exige decisão e revisão humanas.

- Base: `feat/block-5b` em `64a1a41`. O blob de `.github/workflows/deploy.yml` no índice é `3fd8e52`.
- Patch: `C:\Users\Micro\AppData\Local\Temp\claude\s\258844288799\scratchpad\ci-docker\deploy-docker-job.patch`. Ele só acrescenta 94 linhas, num bloco único inserido entre `codeql` e `deploy`. Nenhuma linha existente é removida ou alterada.

## 1. Problema

O `npm run test:sandbox` (`apps/runtime/test/sandbox.docker.ts`, 18 testes, e desde o Adendo 4 `loopContainer.docker.ts`) é a única evidência do isolamento real do contêiner. Ele cobre I01–I18, M1 (cancelamento com Docker real), o enquadramento com nonce, D5, RV-B-L2 e RV-B-L3. Hoje ele roda só localmente, no Windows 11 com Docker Desktop/WSL2 (plano §0.3: "O CI não roda o Docker real"). Consequências:

- Uma regressão no `dockerRunner.ts`, no wrapper ou nos argumentos de `docker create` passa pelo CI verde.
- Nenhuma evidência é independente da máquina do responsável. Hoje é um único ambiente, com Docker Desktop e o armazenamento containerd.
- O comportamento em Linux nativo (Docker Engine, cgroup v2, AppArmor, Yama do host) nunca foi exercitado.

## 2. Alternativas

| # | Alternativa | Prós | Contras |
|---|---|---|---|
| A | **Job opcional separado** no `deploy.yml`, fora do `needs` do deploy e fora dos checks obrigatórios (**recomendada**) | Mesma política já usada em `scope-checker-tests`, `secret-scan-history` e `codeql`. Visível em toda PR, push e dispatch. Não bloqueia a publicação. Não toca nos jobs existentes. | Um job a mais por execução (~3–6 min). Depende do Docker Hub (pull anônimo). |
| B | Passo dentro de `verify-and-build` | Um runner a menos | Enfraquece o isolamento do check obrigatório: uma falha do Docker Hub derrubaria um check obrigatório e a publicação. Altera um job existente. **Rejeitada.** |
| C | Workflow novo (`sandbox.yml`) só com `workflow_dispatch` ou agendamento | Isolado do pipeline de deploy | Não roda em PR, então regressões passam. Cria outro arquivo em `.github/**`, com o mesmo custo de governança. |
| D | Construir uma imagem própria no CI | Controle total do conteúdo | Build não reproduzível sem fixar a base por digest. Mais superfície, e diverge da imagem que os testes locais usam. **Rejeitada agora.** |
| E | Continuar só local | Custo zero | Mantém a lacuna descrita no §1 |

## 3. Desenho da alternativa A (o que o patch faz)

- `runs-on: ubuntu-latest`, `timeout-minutes: 25` no job. Os passos de pull e de teste têm tempo-limite próprio (5 e 15 min).
- `permissions: contents: read` explícito no job, igual ao padrão do workflow. Sem `secrets`, sem `env` com credenciais e sem `id-token`.
- Actions fixadas pelos **mesmos SHAs** já usados no workflow:
  - `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` (v7.0.1), com `persist-credentials: false`.
  - `actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1` (v7.1.0), com `node-version: 24` e `package-manager-cache: false`, sem `cache:`. Assim não há troca de cache com outros jobs.
- **A imagem vem de uma fonte única.** O passo `Resolve pinned sandbox image from the test` extrai a referência `SANDBOX_TEST_IMAGE` do próprio `sandbox.docker.ts`. Ela precisa ser exatamente uma e casar com `^[a-z0-9._/-]+@sha256:[0-9a-f]{64}$`. Assim o digest do CI e o do teste não podem divergir. Uma referência ausente, ambígua ou com tag faz o passo falhar.
- **Pull somente por digest, com conferência.** O passo roda `docker pull --quiet "$IMAGE"` com a referência `nome@sha256:…`. Em seguida:
  - confere que `RepoDigests` contém exatamente `$IMAGE` (`grep -Fxq`);
  - confere que `.Config.Volumes` é `null`, o mesmo critério de `sandboxAvailable`.
  - Nenhuma tag mutável é usada em ponto algum.
- Diagnóstico somente leitura, para registrar as diferenças de ambiente: `docker version`, cgroup, driver, `DockerRootDir`, `SecurityOptions` (seccomp, AppArmor) e `ptrace_scope` do Yama.
- `npm ci --ignore-scripts` em `apps/runtime`, idêntico ao passo de `verify-and-build`. Depois `npm run test:sandbox`, que roda com `--test-concurrency=1`.
- **Limpeza com `if: always()`.** Remove só os ids de `docker ps --all --quiet --no-trunc --filter 'label=agentes.sandbox=1'`, com `docker rm --force --volumes`. Não usa `prune` global e não toca em imagens, redes nem volumes de outros recursos.
- **Sem dependência do deploy.** O job não tem `needs`, e nenhum job depende dele. `deploy.needs` continua `[verify-and-build, build-pages-artifact]`. Os triggers (`on:`) e as permissões globais não mudam. Os checks obrigatórios da proteção da `main` (`verify-and-build`, `scope-checker-tests`) também não mudam.

## 4. Os testes rodariam em Linux? (análise de `sandbox.docker.ts` e `dockerRunner.ts`)

Conclusão: **nenhum ajuste de código é obrigatório** para a primeira execução. Há pontos de risco que só a execução remota confirma, e eles estão listados abaixo com o ajuste a fazer caso falhem.

Pontos verificados como portáveis:

- **`resolveDockerBinary`.** Em Linux procura `docker` (sem `.exe`) e separa o PATH por `:`. Aceita só diretórios absolutos. No runner encontra `/usr/bin/docker`, e `statSync().isFile()` segue links simbólicos.
- **`dockerGlobalArgs` / `dockerGlobal`.** Usam `--config <mkdtemp em os.tmpdir()>` e `--context default`. Em Linux o diretório fica em `/tmp`. Sem `DOCKER_HOST` (que não é repassado), o contexto `default` usa `unix:///var/run/docker.sock`, e o usuário `runner` está no grupo `docker`. A configuração vazia não tem credenciais, o que não atrapalha porque o runtime nunca faz pull (`--pull never`). O pull é feito antes, pelo passo do workflow, com o cliente normal.
- **`dockerEnv`.** Repassa `PATH` e `HOME`. As chaves do Windows (`SystemRoot`, `APPDATA` etc.) simplesmente não existem no Linux, sem efeito colateral.
- **Testes.** `spawnSync("docker", …)` resolve pelo PATH, e `windowsHide` é ignorado fora do Windows. `tmpdir()` e `path.join` são portáveis. `git init -b` exige Git ≥ 2.28, e o runner atende. `host.docker.internal` não resolve no Linux, então a sonda `hostdocker` dá `blocked`, como o teste espera.
- **Imagem.** É um índice multiplataforma, então o runner amd64 obtém o manifesto `linux/amd64`. Em armazenamento clássico (overlay2) o `Id` é o digest da configuração, não o do índice. Por isso a conferência usa `RepoDigests`, e não `Id`. Localmente, com o armazenamento containerd, `RepoDigests` = `["node@sha256:deb5d667…eba6f"]` e `.Config.Volumes` = `null` (verificado no Docker 29.9.2).

Riscos de divergência em Linux nativo, com o ajuste proposto:

| Teste | Risco | Ajuste, se falhar |
|---|---|---|
| I01 `yama` ∈ {1,2,3} e wrapper (exit 74 se 0) | O kernel Azure do runner Ubuntu usa Yama 1 por padrão. Se usar 0, **todos** os testes falham com `engine-failed`. Isso é o comportamento correto (falha fechada), e o diagnóstico registra o valor. | Nenhum ajuste no teste. O CI não deve contornar a recusa. |
| I01 `hostmounts == 0` (grep `/mnt/` em `/proc/mounts`) | Se o `DockerRootDir` do runner estiver sob `/mnt` (disco temporário), as opções `lowerdir=` do overlay conteriam `/mnt/` e o teste daria falso positivo. O diagnóstico mostra `root=`. | Restringir a expressão aos tipos de sistema de arquivos (`9p`, `drvfs`, `virtiofs`, `fuse.grpcfuse`) ou ao ponto de montagem, ignorando as opções. Mudança só no teste. |
| I01 `devices` e `env` (listas exatas) | Esperado igual, porque o motor Linux é o mesmo que o WSL2 usa. Mudaria só com outro runtime OCI. | Atualizar a lista só com evidência do log, sem afrouxar para "contém". |
| I14 `memory-limit` (`OOMKilled`) | No cgroup v2 o motor marca `OOMKilled` pelo evento `oom_kill`. O comportamento é igual ao do WSL2 (também v2), mas é a asserção mais sensível ao motor. | Investigar antes de alterar. Não trocar a asserção por "qualquer falha". |
| Regressão de 2026-12-17 (injeção por `/proc/1/fd/11`) | O perfil AppArmor `docker-default` do Ubuntu permite ptrace/read entre pares do mesmo perfil, então a injeção continua possível e é detectada. Se o AppArmor a bloquear, `injected.status` sairia `completed` e o teste falharia pelo motivo "errado": o ambiente seria **mais** restrito. | Aceitar `completed` só se comprovado que a escrita foi negada (por exemplo, a sonda registra o erro do `printf`). Mudança só no teste, com revisão. |
| I17, M1 e tempos (60 s) | O runner compartilhado é mais lento. As folgas atuais (60 s contra 3 s e 120 s) são amplas. | Nenhum. O tempo-limite do passo é 15 min. |
| Pré-condição | `sandboxAvailable` exige a imagem local. Sem o passo de pull, a suíte falha (não pula), como foi projetado. | Já coberto pelo passo de pull. |

## 5. Consequências

- Passa a existir evidência remota e reproduzível do isolamento em Linux nativo. É um segundo ambiente, que complementa o Windows/WSL2.
- Toda execução do workflow (PR, push na `main`, dispatch) fica cerca de 3–6 min mais longa em paralelo, sem atrasar o deploy, porque o deploy não depende do job.
- Uma falha aparece em vermelho na PR. Ela não bloqueia o merge enquanto o job não for check obrigatório. Torná-lo obrigatório é decisão humana separada, a tomar depois de estabilidade comprovada, como foi feito com `scope-checker-tests`.
- **CI verde neste job não libera a execução real.** A S20 continua fechada, e o job não mexe em nenhuma trava do runtime (`enabled`, `realExecution`).

## 6. Riscos e mitigações

| Risco | Mitigação |
|---|---|
| Código de PR (inclusive de fork) roda com acesso ao Docker do runner, o que equivale a root na VM | A VM do runner hospedado é efêmera e descartada ao fim do job. Não há secrets. O token é somente leitura e não é persistido (`persist-credentials: false`). Em forks o token já é somente leitura. A aprovação de execução de forks (`first_time_contributors`) continua valendo. A exposição é a mesma de `verify-and-build`, que já executa código de teste da PR. |
| Imagem trocada no registro | Pull **somente por digest**, que é endereçado por conteúdo, mais conferência de `RepoDigests`. O digest vem do próprio teste, então não há segunda fonte que possa divergir. |
| Indisponibilidade ou limite de taxa do Docker Hub (pull anônimo) | O job é opcional e não bloqueia o deploy. A falha fica visível e é atribuível ao passo de pull. Evolução possível: espelho no GHCR por digest, o que exige decisão sobre o registro. |
| Contêineres remanescentes | O próprio teste confere `leftovers() == 0`. A limpeza com `if: always()` atinge só o rótulo `agentes.sandbox=1`. A VM é descartada de qualquer forma. |
| Envenenamento de cache | O job não usa cache (`package-manager-cache: false`, sem `cache:`). |
| Actions comprometidas | São os mesmos SHAs de commit já auditados no workflow. Nenhuma action nova. |
| Deriva entre o workflow e o teste | O digest é extraído do teste. Se a constante mudar de forma, o passo falha de forma fechada. |
| Falso positivo de segurança ("CI verde = seguro") | O comentário do job e esta proposta registram que o job não prova a ausência de corridas (D5 é teste de fumaça) e não libera a S20. |

## 7. Testes da proposta

Executados localmente (Windows, Git Bash), **sem aplicar o patch**:

1. `git apply --check -v deploy-docker-job.patch`, sobre a árvore de trabalho: `Checking patch .github/workflows/deploy.yml...`, **rc=0**.
2. `git apply --check --cached -v deploy-docker-job.patch`, sobre o índice: **rc=0**.
3. A expressão de extração do digest, rodada sobre o `sandbox.docker.ts` atual, devolve exatamente 1 referência: `node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f`.
4. `docker image inspect` local da imagem fixada: `RepoDigests` contém exatamente a referência, e `.Config.Volumes` = `null`. Isso confirma que as duas conferências do passo de pull aceitam a imagem correta.
5. O diff contém só linhas `+`, num único hunk (`@@ -327,6 +327,100 @@`). Nenhuma linha dos jobs existentes, de `on:` ou de `permissions:` globais é alterada.

**Não executado:**

- Parser YAML. Python não está instalado, e o pacote `yaml` não está nas dependências locais. A estrutura foi conferida por inspeção, com a mesma indentação dos jobs vizinhos.
- `actionlint`, que não está instalado.
- A execução remota. Ela só acontece depois que a alteração for aplicada e enviada, com autorização humana.

Para validar depois de aplicar, com autorização:

- Rodar `actionlint` ou o parser de subconjunto do revisor.
- Rodar o CI por `pull_request` ou `workflow_dispatch` e conferir:
  - pull e conferência do digest aprovados;
  - `test:sandbox` com 18/18 e 0 pulados;
  - limpeza informando "Nenhum contêiner do sandbox remanescente";
  - `deploy` ignorado fora da `main`;
  - checks obrigatórios inalterados.
- Registrar o número da run no plano §3.

## 8. Recomendação

Adotar a **alternativa A**. O caminho:

1. O responsável decide e autoriza a escrita em `.github/**` (G4).
2. A alteração é aplicada com `git apply deploy-docker-job.patch` num commit isolado, só com o workflow.
3. A revisão humana confere o diff, e o push e a PR são autorizados.
4. A primeira run é registrada no plano §3, com os valores do diagnóstico (Yama, cgroup, `DockerRootDir`, AppArmor).
5. Os ajustes de teste do §4 só são feitos se a run mostrar a divergência correspondente, cada um em commit próprio, sem afrouxar asserções sem evidência.
6. A promoção a check obrigatório fica para decisão humana posterior, depois de algumas runs estáveis.

Observação de ambiente: durante esta análise, a árvore de trabalho tinha alterações não commitadas de outra frente: `apps/runtime/src/execution/loopProcess.ts` e `apps/runtime/src/sandbox/dockerRunner.ts` (acréscimo de `dockerClient`/`dockerCall`), além de dois fixtures novos em `apps/runtime/test/fixtures/`. Elas não afetam esta análise, porque as funções analisadas (`resolveDockerBinary`, `dockerGlobalArgs`, `dockerEnv`) não mudaram, e não foram tocadas.

## Atualização de 2026-12-23 (noite): lições da suíte Docker local e do Linux

- **Lentidão do motor (P8, observada).** Uma rodada local teve 26/27. A sondagem de isolamento passou de 15 s, falhou fechada (correto), e o `rm` único rodou antes de o motor criar o contêiner, que ficou "Created". Corrigido em `34c09f1` com `sweepContainers`, que só confirma a ausência depois de 2 s de leituras vazias. Num runner lento do CI, o mesmo tempo-limite pode deixar o job vermelho. Essa é uma falha segura, não um bug: não aumentar o tempo-limite para "passar".
- **Linux (sem Docker no Linux).** As suítes unitárias rodaram em Linux, dentro da imagem fixada (Node 24/Alpine, kernel WSL2, uid 1000, sem rede, repositório só leitura). Os testes só POSIX rodaram: 0 pulados, inclusive o do preparo 0755 (P3). As falhas restantes são de testes que exigem `git`, que a imagem não tem: 16 no runtime e 47 nos scripts. O runner `ubuntu-latest` tem `git` e Docker nativos: este job é o caminho para a evidência D4.
- **Pré-requisitos inalterados:** decisão e revisão humanas para `.github/**` (G4); job opcional, não obrigatório, até haver histórico estável.
