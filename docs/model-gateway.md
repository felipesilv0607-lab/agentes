# Model Gateway (Bloco 3)

Código: `apps/runtime/src/models/`. Testes: `apps/runtime/test/models.test.ts` (provedores simulados; nenhuma chamada paga).

## O que existe

- Interface comum `generate(provider, { messages, system?, maxOutputTokens? })` para **Ollama** (local), **OpenAI** (Chat Completions) e **Anthropic** (Messages API, `anthropic-version: 2026-10-21`), com adaptadores separados.
- Validação do pedido (1 a 32 mensagens, começa e termina com `user`, até 32 000 caracteres por mensagem e 64 000 no total, `maxOutputTokens` de 1 a 16 000, campos desconhecidos recusados).
- Tempo-limite, limite de 2 MiB na resposta, redirecionamentos recusados (a chave nunca vai para outro host), endpoints hospedados fixos, Ollama somente em loopback.
- Classificação de erros com códigos estáveis: `gateway-disabled`, `provider-not-configured`, `invalid-request`, `content-rejected`, `busy`, `local-rate-limit`, `timeout`, `unavailable` (falha de rede, 408, 5xx, 529), `rate-limited` (429, com `retryAfterSeconds`), `auth-failed` (401/403), `provider-error`, `bad-response`. Nenhuma mensagem inclui chave, corpo de resposta ou conteúdo do pedido.
- Limites locais: 2 chamadas simultâneas e N chamadas por minuto (padrão 20).
- Registro de uso com **somente metadados** (provedor, modelo que respondeu, resultado, motivo de término, latência, tokens), até 200 entradas em memória. Prompts e respostas nunca são registrados.
- Recusa do provedor (`stop_reason: "refusal"` na Anthropic; `refusal`/`content_filter` na OpenAI) vira `finishReason: "refusal"`. Na Anthropic, modelos que aceitam fallback no servidor recebem `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`), e o modelo que de fato respondeu é registrado.
- Guarda de conteúdo de saída (defesa em profundidade, **não** barreira): recusa pedidos com chaves privadas, padrões de chaves de API, tokens Bearer, caminhos de usuário locais, o token do runtime, a raiz do repositório e as chaves configuradas.

## O que NÃO existe (limites aprovados)

- **Nenhuma rota HTTP aciona modelos** (testado: `/api/models`, `/api/generate`, `/api/chat` → 404/405).
- **Nenhum agente chama o gateway**: nenhum agente executa, e o Permission Engine continua decidindo negar a capacidade `model` para todos os agentes (inalterado).
- **Sem leitura de arquivos** e sem acesso ao workspace. Enquanto R-01, R-02 e R-03 (auditoria humana) e A-M3 estiverem abertos, nenhum conteúdo do repositório pode ser enviado a provedores.
- Sem streaming, ferramentas (tool use) ou visão.

## Configuração (variáveis de ambiente do runtime)

Desativado por padrão. As chaves usam o prefixo `AGENTES_` de propósito: o runtime **não** reaproveita `OPENAI_API_KEY`/`ANTHROPIC_API_KEY` globais da máquina, para que nenhum consumo pago aconteça sem configuração explícita para este projeto.

| Variável | Padrão | Observação |
|---|---|---|
| `AGENTES_MODEL_GATEWAY_ENABLED` | desativado | somente o valor exato `true` ativa |
| `AGENTES_MODEL_TIMEOUT_MS` | `60000` | 1 000 a 300 000 |
| `AGENTES_MODEL_MAX_CALLS_PER_MINUTE` | `20` | 1 a 600 |
| `AGENTES_OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | somente http em loopback |
| `AGENTES_OLLAMA_MODEL` | — | obrigatório para configurar o Ollama (ex.: `llama3.2`) |
| `AGENTES_OPENAI_API_KEY`, `AGENTES_OPENAI_MODEL` | — | ambos obrigatórios; sem modelo padrão |
| `AGENTES_ANTHROPIC_API_KEY` | — | obrigatório para configurar a Anthropic |
| `AGENTES_ANTHROPIC_MODEL` | `claude-opus-5-5` | |

No PowerShell (exemplo com Ollama local, sem custo):

```text
$env:AGENTES_MODEL_GATEWAY_ENABLED = "true"
$env:AGENTES_OLLAMA_MODEL = "llama3.2"
cd apps/runtime
npm run model:smoke -- ollama
```

`npm run model:smoke -- <ollama|openai|anthropic>` envia **uma** mensagem fixa e não sensível e imprime só metadados e os primeiros caracteres da resposta. OpenAI e Anthropic cobram pelo uso: execute somente quando quiser verificar a integração. O status do gateway aparece em `GET /api/status` (`modelGateway`: ativado, provedores configurados, modelo, total de chamadas e falhas; nunca as chaves).

## Verificação feita nesta entrega

- Testes com provedores simulados: formato de requisição e resposta dos três adaptadores, cabeçalhos, ausência de `temperature`, recusas, fallback, tempo-limite, indisponibilidade, 401/429/529/500/400, resposta não JSON e grande demais, limites locais, pedido inválido, guarda de saída, registro de uso sem conteúdo e ausência de segredos em JSON/`inspect`/mensagens.
- **Não executado:** nenhuma chamada real a OpenAI, Anthropic ou Ollama (nenhuma credencial foi usada; o Ollama não foi testado contra um servidor real).
