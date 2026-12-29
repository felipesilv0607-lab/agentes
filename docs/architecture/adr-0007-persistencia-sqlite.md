# ADR 0007 — Persistência local do runtime em SQLite (journal somente de acréscimo)

- **Status:** PROPOSTA (2026-12-23). Implementada atrás de configuração opcional (`AGENTES_RUNTIME_DATA_DIR`); **sem o diretório, o runtime continua só em memória**. Aceite é decisão humana.
- **Bloco:** 7 (persistência). Substitui a linha "Bloco 7 — PostgreSQL, VPS" do roadmap como primeira etapa; PostgreSQL fica para quando houver requisito de servidor multiusuário.
- **Redação:** mesmo modelo que implementou o código. A revisão por subagentes de IA **não** equivale a revisão humana.

## 1. Problema

Conversas, planos, tarefas, idempotência e o Event Store viviam só em memória: tudo se perdia ao reiniciar (RQ-04, RQ-11, RQ-80, RQ-81; RV-A-I4). O caminho do chat precisa continuar **síncrono, sem `await`** (ADR 0003, seção 4.2), e a Unit of Work troca referências em memória com restauração em caso de falha.

## 2. Alternativas

| Opção | Prós | Contras |
|---|---|---|
| **A. Journal SQLite (`node:sqlite`) dentro da transação da Unit of Work** (escolhida) | Nenhuma dependência nova (Node 24 embutido, sem aviso experimental em 24.15); síncrono, compatível com a seção 4.2; um único ponto de gravação; reidratação reaproveita a validação existente | Arquivo cresce até os limites dos armazenamentos; leitura continua em memória |
| B. Tabelas por armazenamento (projeções com UPDATE) | Consultas SQL diretas | Muito mais código; UPDATE contradiz o modelo somente de acréscimo; duas fontes de verdade |
| C. PostgreSQL | Multiusuário, servidor | Serviço externo; interfaces teriam de virar assíncronas (pipeline da seção 4.2 inteiro); sem requisito atual |
| D. Arquivo JSON reescrito | Trivial | Sem atomicidade nem integridade; perda em queda de energia |

## 3. Decisão

1. **Uma tabela `journal`** (`seq`, `recorded_at`, `payload`, `prev_hash`, `hash`), uma linha por unidade publicada; `payload` = operações (`events`, `conversation`, `messages`, `task`, `idempotency`).
2. **Gatilhos** recusam `UPDATE` e `DELETE` em `journal` e `schema_migrations`.
3. **Hash encadeado**: `sha256(prev ‖ seq ‖ recorded_at ‖ payload)`, gênese `0×64`. Conferido inteiro a cada abertura.
4. **Atomicidade**: `BEGIN IMMEDIATE` → grava a linha → `publish` em memória → `COMMIT`. Qualquer exceção → `ROLLBACK` + `restore` da Unit of Work → 503. `append` do pipeline de observabilidade: falha de gravação recusa o evento e põe o Event Store em falha fechada até reiniciar (o tracker já memorizou o evento; a reprodução do journal no reinício é consistente).
5. **Reidratação** na inicialização pelos mesmos validadores da escrita (contrato do evento, tracker de versões com status igual ao gravado, `seq` contíguo, `messageCount`, invariante da projeção de tarefas, limites). Qualquer divergência **impede a inicialização**.
6. **Migrações** numeradas, só para frente, com SHA-256 do SQL conferido; banco de versão desconhecida/mais nova → recusa.
7. **`PRAGMA`**: `locking_mode=EXCLUSIVE` (um único processo abre o banco), `journal_mode=WAL`, `synchronous=FULL`, `trusted_schema=OFF`, extensões desligadas, chaves estrangeiras ligadas.
8. **Local**: diretório absoluto **fora do repositório** (recusado dentro, sem distinção de caixa no Windows); arquivo regular, sem link nem hardlink; sugestão `%LOCALAPPDATA%\agentes\data`. `*.sqlite` já está em `readDeny`.
9. **Backup/restauração** (`npm run storage -- …`), sempre com o runtime parado: `VACUUM INTO` numa pasta privada (0700) dentro do diretório de dados → conversão para arquivo único → verificação → publicação em arquivos novos criados com exclusividade (0600), com o manifesto (`sha256`, bytes, cabeça da cadeia, versão do esquema). O SQLite nunca grava no destino, e uma falha desfaz os dois arquivos e o preparo (CodeQL 5, 2026-12-28). Limites: um processo com a mesma conta lê o banco original; no Windows, quem lê o backup é definido pela ACL da pasta de destino; o runtime morto no meio pode deixar uma pasta `.backup-*` ou uma cópia `.restore-*` nos dados (item 10); o manifesto não é assinado. Restauração confere manifesto, SHA-256, integridade e cabeça; copia para temporário, confere e renomeia; banco existente só com `--replace`, e o anterior é **preservado** (`.replaced-<data>`), nunca apagado. Falha durante a troca a desfaz.
10. **Sobras de operação interrompida** (2026-12-28): `npm run storage -- leftovers <dados> [--remove]`. Nunca automático; sem `--remove`, só relata. Exige o runtime parado e o banco atual íntegro. Só apaga, arquivo por arquivo e sem recursão, o que tem nome, tipo, dono e conteúdo criados pelo runtime, está parado há mais de 1 h e é cópia incompleta ou já contida na cadeia do banco atual. Cópia íntegra de outra história fica. A idade usa a data mais recente entre conteúdo, metadados e criação: no Windows, uma cópia recém-criada herda a data de conteúdo do original.
11. **Trava do diretório de dados e restauração incompleta** (2026-12-28): restauração, backup e limpeza seguram `maintenance.lock` do começo ao fim, e o runtime a pega para abrir o banco. É o bloqueio de arquivo do SQLite, o mesmo do journal; o sistema o solta se o processo morrer. `.restore-pending` existe do início da restauração até haver um banco conferido no lugar (conteúdo: item 12). Sem banco (ou com 0 byte) e com qualquer rastro de restauração (`.restore-*`, `.replaced-*`), o runtime recusa abrir (`restore-interrupted`) em vez de criar um banco vazio; repetir a restauração resolve. **Limites:** a trava só vale entre processos deste código na mesma máquina; numa queda de energia, a ordem das renomeações no disco depende do sistema de arquivos.
12. **O marcador identifica o banco esperado** (PD-20, 2026-12-29). Até `a3653f5` ele era um arquivo vazio, e o runtime aceitava qualquer banco com mais de 0 byte. Agora:
    - **Formato:** JSON `agentes-runtime-restore`, versão 2: operação, início, destino, banco esperado (SHA-256, bytes, cabeça da cadeia) e banco anterior (SHA-256, bytes, nome de preservação e se era conhecido). É gravado por rascunho e renomeação, antes de qualquer outro arquivo mudar.
    - **Regra:** com marcador, só dois bancos são aceitos: o restaurado ou o anterior intacto, byte a byte e sem WAL pendente. Só depois da prova o marcador sai, e só depois disso o banco é aberto para escrita. Qualquer outro caso é recusa, sem apagar nada.
    - **Por que o conteúdo e não o inode:** o inode é reaproveitado, muda quando a pasta é copiada e não prova conteúdo. O nome fixo do destino e o SHA-256 bastam. O andamento não é gravado, porque poderia ficar atrasado em relação ao disco: é deduzido do banco que está no lugar.
    - **Banco desconhecido:** restaurar por cima dele o preserva, mas registra que não era conhecido. Se essa restauração falhar, ele continua recusado.
    - **Marcador vazio, corrompido ou de versão mais nova:** recusa. Repetir a restauração guarda o marcador antigo como `.restore-unknown-<operação>`.
    - **Sem marcador:** banco com zero linhas ao lado de rastros de restauração também é recusado. É o que uma versão anterior à trava cria quando inicia no meio da troca.
    - **Troca:** a cópia nasce 0600 e uma falha de gravação não deixa sobra. No POSIX, o bloqueio do banco anterior fica com a restauração até ele sair do lugar; no Windows, o sistema recusa renomear arquivo aberto. A volta não acontece por cima de WAL alheio, e uma cópia que outro alterou não é apagada.
    - **Erros:** banco em uso, banco corrompido, trava corrompida e falta de acesso têm códigos próprios. Procedimentos no runbook, seção 4.

    **Limites:** só processos deste código respeitam a trava e o marcador. Uma versão antiga que inicie sobre um banco desconhecido o abre. No POSIX, resta um intervalo mínimo entre conferir que o destino está livre e renomear: um banco vazio criado ali por versão antiga seria sobrescrito. Pasta de rede montada com letra não é detectada, e nela nem trava nem renomeação são garantidas. Queda de energia real não foi testada.

## 4. Consequências e riscos

| Risco | Tratamento |
|---|---|
| Quem tem escrita no arquivo reescreve a cadeia inteira ou trunca o final | Não detectável só pela cadeia. Mitigação: comparar a cabeça com a do último manifesto de backup. Residual documentado |
| Texto das conversas em claro no disco | **Pendente (decisão humana)**: BitLocker/EFS ou cifragem na aplicação |
| `maxEvents` vira capacidade permanente (eventos nunca são apagados) | Falha fechada (503) como antes; inicialização recusa se o persistido exceder `maxEvents`. **Retenção/rotação: decisão humana pendente** (rotação manual = backup + diretório novo) |
| Backup exige o runtime parado (bloqueio exclusivo) | Aceito para uso local monousuário; backup online fica para quando houver requisito |
| Segredo dos cursores é por processo | Cursores antigos deixam de valer após reiniciar; o cliente recomeça a listagem (sem perda de dados) |
| Crescimento do arquivo | Limitado pelos tetos dos armazenamentos (50 conversas × 500 mensagens, 2 MiB de texto, `maxEvents`, 1 000 idempotências vigentes) |

## 5. Testes (evidência local, 2026-12-23)

`apps/runtime/test/persistence.test.ts` (governança), 13 testes: recuperação ponta a ponta pela API HTTP (mesmas listagens, mesmo `/api/events`, idempotência após reinício, sequências contínuas); observabilidade sem chat; configuração; gatilhos; adulteração (conteúdo, lacuna, encadeamento, payload) → recusa; migração nova/adulterada; bloqueio exclusivo; atomicidade (falha antes e depois do `publish`); falha fechada do `append`; reidratação incoerente; capacidade; backup/restauração e recusas (checksum, cabeça, manifesto ausente, destino existente). Mutação: 7/7 mutantes mortos. Ensaio com o processo real: mensagem → **encerramento forçado** → `verify` → `backup` → `restore` → runtime volta com as mensagens.

**PD-20 (2026-12-29):** `restoreRecovery.test.ts`, `restoreKilledReplacing.test.ts` e `restoreKilledFresh.test.ts`. Processo real morto antes e depois de cada operação de arquivo do Node; versão antiga concorrente; falha dupla; marcador inválido; erro de disco e de permissão. As operações internas do SQLite não são pontos de morte nesses testes.

**Não testado:** queda de energia real; disco cheio real (simulado por injeção); Linux/CI remoto (o `npm test` do runtime roda no CI e inclui este arquivo; ainda não executado remotamente).

## 6. Revisão adversarial e auditoria funcional (2026-12-23)

Corrigidos em `8fe4ff6` (revisão adversarial, subagente; não é revisão humana): WAL/SHM órfãos (Alta), caminho real do diretório de dados e do backup contra junção/UNC/8.3 (Média), reidratação pelos validadores do contrato (Média), TOCTOU na restauração e backup de diretório sem banco (Baixas). Auditoria funcional da mesma data: dados sobrevivem a encerramento forçado no Windows; idempotência vale após reinício.

## 7. Dados em repouso: análise de criptografia (decisão humana pendente)

**Situação:** com `AGENTES_RUNTIME_DATA_DIR`, o texto das conversas, os planos e as respostas idempotentes ficam **em claro** em `runtime.sqlite` (e no `-wal` até a consolidação), protegidos só pelas permissões do sistema de arquivos (diretório 0700 no POSIX; ACL herdada do perfil do usuário no Windows). A persistência continua **opcional e desligada por padrão**.

| Alternativa | Gestão e proteção da chave | Perda de chave | Backup/restauração | Compatibilidade | Contra máquina comprometida |
|---|---|---|---|---|---|
| **A. Manter em claro + permissões do SO** (atual) | — | — | Simples; backup em claro | Total | Não protege (o atacante com o usuário lê tudo) |
| **B. Criptografia do volume pelo SO** (BitLocker/FileVault/LUKS), documentada como requisito | SO/TPM | Recuperação pela chave do volume | Backups precisam de destino também cifrado | Total, sem código | Protege disco roubado/máquina desligada; não protege sessão ativa |
| **C. Criptografia por campo** (AES-256-GCM do texto antes de gravar; chave protegida pelo SO: DPAPI no Windows, Keychain no macOS, libsecret no Linux) | Chave aleatória por instalação, envolvida pelo cofre do SO; nunca no diretório de dados nem no código | **Histórico irrecuperável** sem cópia da chave → exige exportação explícita da chave de recuperação | Backup cifrado (bom); restauração em outra máquina exige a chave | Exige migração v2 e mudar o hash encadeado (cobre o texto cifrado); sem dependência nativa nova se usar `node:crypto` + cofre via processo do SO | Protege arquivo copiado/backup vazado; não protege sessão ativa (a chave é aberta pelo runtime) |
| D. SQLCipher (banco inteiro cifrado) | Igual a C | Igual a C | Igual a C | **Dependência nativa** (abandona `node:sqlite`), compilação por plataforma | Igual a C |

**Riscos comuns:** nenhuma opção protege contra malware rodando como o usuário enquanto o runtime está aberto; chave fixa, no código ou ao lado dos dados é proibida (não seria criptografia); uma implementação apressada de C/D pode causar **perda irrecuperável do histórico**.

**Recomendação técnica:** curto prazo **B** (documentar como requisito para ligar a persistência; zero risco de perda) mais o aviso já exibido no chat; médio prazo **C**, só com: migração v2 testada com reversão, chave de recuperação exportável com confirmação explícita, teste de perda de chave (o runtime recusa iniciar sem apagar nada), backup/restauração cifrados testados e revisão de segurança independente. **Nada disto foi implementado.**

## 8. Retenção (auditoria funcional, bug 1; decisão humana pendente)

**Problema provado:** com persistência, a capacidade (50 conversas, 2 MiB de texto, reserva de planejamento do Event Store) **não volta** ao reiniciar; não há rota nem comando de exclusão. Após atingir o teto, o chat recusa novas conversas permanentemente (`503 conversation-capacity-exceeded`).

| Alternativa | Efeito | Integridade |
|---|---|---|
| **A. Compactação offline pela CLI** (`storage compact --keep N`, runtime parado): grava um banco NOVO só com as N conversas mais recentes e seus eventos, preserva o anterior como `.replaced-<data>` | Libera espaço sem apagar nada automaticamente | Nova cadeia com gênese que registra o hash da cabeça antiga; o banco antigo continua verificável |
| B. Rota DELETE / arquivamento pela interface | UX direta | Exige evento de exclusão no journal somente de acréscimo e tombstone; amplia a superfície HTTP de escrita |
| C. Expiração automática por idade | Sem ação humana | Apaga dados sem confirmação: contraria "sem perda silenciosa" |

**Recomendação técnica:** **A** primeiro (não muda a API, não apaga nada, reversível); B depois, se a pessoa quiser excluir pela interface. Depende da decisão sobre retenção de dados (quanto guardar, por quanto tempo). **Não implementado.**

Riscos menores registrados na auditoria: o limite de taxa do chat é zerado a cada reinício (só em memória; acesso só por loopback) e requisições recusadas também consomem o balde (comportamento documentado em `rateLimit.ts`).

