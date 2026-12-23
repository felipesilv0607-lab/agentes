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
9. **Backup/restauração** (`npm run storage -- …`), sempre com o runtime parado: `VACUUM INTO` em arquivo novo → conversão para arquivo único → verificação → manifesto (`sha256`, bytes, cabeça da cadeia, versão do esquema). Restauração confere manifesto, SHA-256, integridade e cabeça; copia para temporário, confere e renomeia; banco existente só com `--replace`, e o anterior é **preservado** (`.replaced-<data>`), nunca apagado.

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

**Não testado:** queda de energia real; disco cheio real (simulado por injeção); Linux/CI remoto (o `npm test` do runtime roda no CI e inclui este arquivo; ainda não executado remotamente).
