# Agente.s — Runbook de operação e recuperação (local)

**Natureza:** procedimento operacional para o ambiente LOCAL (Windows 11, Node 24, Docker Desktop opcional). Redigido por IA em 2026-12-23 (Adendo 4). **Não autoriza execução real** de agentes, porque a S20 continua fechada no código. Não existe deploy de produção do runtime.

Fonte das variáveis: os cabeçalhos de `apps/runtime/src/config.ts`, `apps/runtime/src/models/config.ts` e `apps/dashboard/vite.config.ts`. Em caso de divergência, vale o código.

## 1. Variáveis de ambiente

### Runtime (`apps/runtime`)

| Variável | Padrão | Observação |
| --- | --- | --- |
| `AGENTES_RUNTIME_TOKEN` | (obrigatória) | 32 a 512 caracteres visíveis. Nunca registrada. |
| `AGENTES_RUNTIME_HOST` | `127.0.0.1` | Só loopback (`127.0.0.1` ou `::1`). |
| `AGENTES_RUNTIME_PORT` | `8787` | O valor `0` só é aceito em testes. |
| `AGENTES_RUNTIME_ALLOWED_ORIGINS` | `http://127.0.0.1:5173` | Separadas por vírgula, só http(s) em loopback. |
| `AGENTES_RUNTIME_CHAT_ENABLED` | `false` | Desligado: API 1.0 somente leitura. |
| `AGENTES_RUNTIME_WRITE_TOKEN` | (obrigatória com o chat) | Precisa ser diferente do token de leitura. |
| `AGENTES_RUNTIME_EXECUTION_ENABLED` | `false` | Só com o chat ligado. Monta as rotas de preparação, aprovação e cancelamento. **Não libera execução real** (a aprovação responde 423). |
| `AGENTES_RUNTIME_DATA_DIR` | (ausente = só memória) | Caminho absoluto fora do repositório (journal SQLite, ADR 0007 proposta). |

### Model Gateway (desativado por padrão)

| Variável | Padrão | Observação |
| --- | --- | --- |
| `AGENTES_MODEL_GATEWAY_ENABLED` | desativado | Só o valor `true` ativa. |
| `AGENTES_MODEL_TIMEOUT_MS` | `60000` | Aceita de 1000 a 300000. |
| `AGENTES_MODEL_MAX_CALLS_PER_MINUTE` | `20` | Aceita de 1 a 600. |
| `AGENTES_OLLAMA_BASE_URL` / `AGENTES_OLLAMA_MODEL` | `http://127.0.0.1:11434` / (obrigatória) | Endereço só em loopback. |
| `AGENTES_OPENAI_API_KEY` / `AGENTES_OPENAI_MODEL` | (ambas obrigatórias) | A chave nunca vai para arquivos nem logs. |
| `AGENTES_ANTHROPIC_API_KEY` / `AGENTES_ANTHROPIC_MODEL` | (obrigatória) / `claude-opus-5-5` | |

### Dashboard (`apps/dashboard`, servidor de desenvolvimento)

`AGENTES_RUNTIME_URL`, `AGENTES_RUNTIME_TOKEN`, `AGENTES_RUNTIME_WRITE_TOKEN`, `AGENTES_RUNTIME_CHAT_ENABLED` e `AGENTES_RUNTIME_EXECUTION_ENABLED` são lidas pelo proxy local, que injeta os tokens no servidor. Os tokens nunca vão para o bundle, e o `check-bundle` confere isso. `VITE_AGENTES_PUBLIC_DATA_URL` só é usada no build `published`.

## 2. Estados de recusa do runtime e o que fazer

| Resposta | Significado | Ação |
| --- | --- | --- |
| 423 `execution-gate-closed` | Portão da S20 fechado (`s20Stage: "closed"`) **ou** a etapa aberta não libera o modo de acesso deste agente (liberação por papel). Recusa **antes** de conferir o código e o vínculo; nada é consumido. | Nenhuma: é o comportamento esperado desta versão. |
| 423 `isolation-unavailable` | O lançador não tem isolamento completo (rede, sinais etc.). No lançador em contêiner, o isolamento é MEDIDO por uma sondagem na inicialização (`probeLoopIsolation`). | Nenhuma: lançar fica bloqueado nesse ambiente. Confira se o Docker aplica `--network none`, `--read-only`, seccomp e namespace de PID próprio. |
| 503 `recovery-pending` | A recuperação da inicialização falhou. O Coordinator recusa aprovações e nunca retoma nada. | Ver a mensagem no terminal. Reinicie o runtime depois de corrigir a causa. |
| 503 `intervention-required` | Uma parada **não foi confirmada** (`stop-unconfirmed` ou `sandbox-stop-unconfirmed`). O processo do laço ou um contêiner podem estar vivos. | Seção 3. Depois, reinicie o runtime. |
| 503 `runtime-closing` | O runtime está encerrando. | Aguarde e inicie de novo. |
| 409 `binding-changed` / `task-not-planned` | O plano ou os parâmetros mudaram desde que foram exibidos. | Confira e prepare de novo. |
| Terminal: "código de aprovação … OMITIDO" | A saída do runtime não é um terminal interativo (redirecionada para arquivo, serviço ou pipe). O código nunca vai para log (Z22). | Para aprovar, inicie o runtime num terminal interativo (PowerShell, Windows Terminal, cmd). No Git Bash (mintty) sem `winpty`, o Node vê um pipe e o código também é omitido. Um terminal que grava o histórico (`script`, `tmux pipe-pane`, log de rolagem) ainda guarda o código: risco residual. |

## 3. Parada não confirmada: verificação manual

1. Contêineres do Agente.s, **somente pelos rótulos próprios**:
   `docker ps --all --filter label=agentes.sandbox=1 --format "{{.Names}} {{.Status}} {{.Labels}}"`
2. Contêineres do laço: `docker ps --all --filter label=agentes.role=loop`. Cada um tem os rótulos `agentes.run=<uuid>` e `agentes.instance=<uuid>`.
3. Remova **pelo nome ou id exato**, somente contêineres da instância parada: `docker rm --force <nome>`. **Nunca** use `docker container prune` sem filtro, nem remova contêineres de outra instância viva.
4. Processo local do laço (lançador de processo, só em testes): no Gerenciador de Tarefas, procure `node` com o argumento `loopClient`.
5. Diretórios de preparo do laço: `%TEMP%\agentes-loop-XXXXXX`. A fábrica do lançador remove os que têm mais que o teto de vida mais 10 min. Remova manualmente só se nenhum runtime estiver rodando.
6. Teto de vida: todo contêiner do laço morre sozinho no teto (orçamento Z23 de 30 min + 2 min). O supervisor é o PID 1 do contêiner e não depende do runtime.

## 4. Persistência (journal SQLite, ADR 0007 proposta)

- **Não defina `AGENTES_RUNTIME_DATA_DIR` antes da decisão D8** (ADR 0007, proposta): o journal grava o conteúdo das conversas em claro, sem exclusão nem retenção, e a exceção Q1 da ADR 0003 deixa de valer. Sem a variável, nada é gravado em disco.
- Conferir: `npm run storage -- verify <dados>\runtime.sqlite`, em `apps/runtime`.
- Backup: `npm run storage -- backup <dados> <destino>`, com o runtime **parado** (o journal usa bloqueio exclusivo). Use uma pasta de destino só sua: no Windows, quem lê o backup é definido pela permissão da pasta. Se o processo for interrompido, pode sobrar nos dados uma pasta `.backup-*` com uma cópia das conversas. `npm run storage -- leftovers <dados>` lista as sobras, e `--remove` apaga só as que são seguras: sem atividade há mais de 1 hora e que repetem o banco atual ou estão incompletas. Uma sobra marcada `other-history` pode ser a única cópia daquele histórico: confira antes de apagar à mão.
- **Restauração incompleta (`restore-interrupted`):** o runtime recusa iniciar quando não há `runtime.sqlite` (ou ele tem 0 byte) e existe `.restore-pending`, `.restore-<código>.sqlite` ou `runtime.sqlite.replaced-<data>` nos dados. Assim ele não cria um banco vazio. Restaure de novo a partir de um backup conferido. O banco anterior, se havia um, está em `.replaced-<data>`. Para começar do zero de propósito, use outra pasta de dados.
- **`database-locked-or-unavailable`:** o runtime, um backup, uma restauração ou uma limpeza está usando a pasta. Espere terminar. Não apague `maintenance.lock`: o arquivo é permanente, e a trava se solta sozinha quando o processo acaba.
- Restauração: `npm run storage -- restore <backup> <dados> [--replace]`, com o runtime **parado**.
- Se a cadeia, o esquema ou os dados estiverem inconsistentes, a inicialização é recusada (falha fechada). Não edite o banco à mão: restaure um backup conferido.
- Relógio que volta (NTP, VM): até 24 h é tolerado na idempotência persistida. Além disso, a inicialização é recusada.
- Criptografia em repouso: **não implementada**. Decisão pendente: a recomendação é um volume cifrado pelo SO (BitLocker) agora e envelope de chaves depois. O banco contém o conteúdo das conversas.

## 5. Verificações antes de enviar mudanças (de `AGENTS.md` e da memória do projeto)

Execute, nesta ordem:
- runtime: `npm test`, `npm run typecheck` e `npm run test:sandbox` (Docker real; sem Docker os testes **falham**, não são pulados);
- scripts: `node --test scripts/*.test.mjs`;
- dashboard: `npm test`, `typecheck`, `typecheck:test`, `lint` e `build`;
- bundles: `check-bundle` nos modos demo e published;
- auditoria: `npm audit` no runtime e no dashboard;
- segredos: `node scripts/secret-scan.mjs` e `node scripts/secret-scan.mjs --history`.

CI verde não é aprovação de segurança, e testes verdes não liberam a S20.
