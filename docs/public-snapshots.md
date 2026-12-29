# Snapshots públicos: gerar, inspecionar e publicar

Código: `apps/publisher/`. Contrato: `docs/observability-contracts.md`. Decisão: `docs/architecture/adr-0002-observabilidade-e-publicacao.md`.

## Princípios

- O Publisher é um processo **separado** do runtime, sem dependências, que só lê rotas GET autorizadas do runtime local.
- Ele **nunca** executa `git`, nunca faz push e não tem credencial de publicação.
- Modo padrão: **ensaio** (grava localmente para inspeção). A cópia para o repositório de dados exige comando explícito e confirmação digitada. Commit e push são sempre feitos pelo humano.
- Falha fechada: se qualquer validação falhar, nada é gravado e o último snapshot válido permanece.
- **Só o DTO validado é gravado, sempre na forma canônica** (desde `0b4a87a`, 2026-12-19; revisão RV-B-L1): o texto do snapshot é lido com `JSON.parse`, validado pelo parser estrito do contrato (que monta um DTO novo, campo a campo, e recusa chave desconhecida, inclusive `__proto__`, e tipo inválido) e reserializado (`JSON.stringify(dto, null, 2)` seguido de quebra de linha). O texto recebido precisa ser **idêntico** a essa forma canônica; qualquer diferença é recusada: chave JSON duplicada, escape `\u`, outra ordem de chaves, espaços, CRLF, campo extra. O arquivo gravado, o hash do índice e a varredura de vazamentos usam só o texto canônico; o JSON original nunca é copiado.

## 1. Gerar um snapshot (ensaio)

Com o runtime em execução (ver README, "Executar no Windows"), em outro PowerShell com o **mesmo** token:

```text
$env:AGENTES_RUNTIME_TOKEN = "<mesmo token do runtime>"
cd apps/publisher
npm run snapshot
```

Saída padrão: `apps/publisher/out/` (ignorado pelo Git). Para outro diretório: `$env:AGENTES_PUBLISHER_OUT_DIR = "<caminho>"`, que precisa ficar **fora** do repositório de código (qualquer outro lugar dentro dele é recusado, para que os arquivos não entrem no build do Pages sem confirmação).

Layout gerado (o mesmo do repositório de dados):

```text
latest.json                              último snapshot válido
index.json                               histórico (mais recente primeiro, até 200)
snapshots/AAAA/MM/AAAAMMDDTHHMMSSZ.json  cada snapshot
```

Snapshots na mesma janela de 5 minutos substituem a entrada anterior (o horário público é arredondado).

## 2. Inspecionar

- Abra `latest.json`: devem existir somente os campos do contrato (agentes com id, estado e horário arredondado; contagens de eventos; postura de segurança).
- Confirme que não há tarefa, texto livre, caminho, nome de máquina, e-mail ou token.
- O Publisher já faz isso automaticamente (lista de permissão, parser estrito, varredura de padrões e de valores protegidos), mas a inspeção humana é parte do procedimento antes de publicar.

## 3. Preparar o repositório público de dados (uma vez, ação humana)

Ainda **não criado** (fora do escopo desta entrega). Quando decidido:

1. Criar um repositório público separado (ex.: `agentes-data`), sem código, e habilitar o GitHub Pages a partir da branch principal.
2. Cloná-lo **fora** do repositório de código (o Publisher recusa destino dentro dele).
3. Se for usada automação futura, a credencial deve ter permissão somente nesse repositório (fine-grained, `contents: write`, validade curta). Nesta fase não há automação: o push é manual, com a credencial normal do Git do desenvolvedor.

## 4. Copiar o ensaio para o repositório de dados

Pré-requisitos: o runtime em execução e `AGENTES_RUNTIME_TOKEN` definido (a cópia confere os ids do catálogo com o runtime). Toda a história do diretório de ensaio é revalidada com o catálogo e o contrato atuais: se o catálogo de agentes mudar, snapshots antigos do ensaio passam a ser recusados (falha fechada); nesse caso, gere um ensaio novo em diretório vazio.

```text
cd apps/publisher
npm run publish:copy -- --to C:\caminho\para\agentes-data
```

O comando revalida cada arquivo (hash do índice, parser estrito, forma canônica e varredura sobre o texto canônico), mostra um resumo e pede que você digite `PUBLICAR`. Um arquivo do ensaio editado à mão, mesmo com dados equivalentes (por exemplo, JSON compacto ou com escapes), é recusado antes da pergunta e nada é copiado; gere um ensaio novo. Snapshots produzidos pelo Publisher antes de `0b4a87a` já estão na forma canônica (a serialização não mudou) e continuam aceitos. Depois:

```text
cd C:\caminho\para\agentes-data
git status
git diff
git add latest.json index.json snapshots
git commit -m "data: snapshot"
git push
```

## 5. Apontar o dashboard público para os dados

Build do dashboard em modo PUBLICADO (a CSP passa a permitir somente `'self'` e a origem dos dados):

```text
cd apps/dashboard
$env:VITE_AGENTES_PUBLIC_DATA_URL = "https://<usuário>.github.io/agentes-data"
npm run build:published
node scripts/check-bundle.mjs --mode published --data-origin https://<usuário>.github.io
```

Para que o site do GitHub Pages use esse modo, o workflow de deploy precisa construir com `--mode published` e essa variável. **Isso não foi feito**: o site publicado continua em DEMO até decisão humana.

## Comportamento do dashboard público

- Mostra sempre "último estado conhecido", com data e idade da publicação.
- Até 60 minutos após a publicação: "o runtime estava online na publicação". Depois: "Runtime offline — último estado conhecido publicado há X".
- Se `latest.json` estiver indisponível ou inválido, não mostra dado nenhum no lugar (sem simulação); se já tinha um snapshot válido, mantém esse e avisa.
- O histórico vem de `index.json`; divergência entre índice e `latest.json` gera aviso.
