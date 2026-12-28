# Proposta: onde fica o `run` do verificador de escopo (PD-15)

Data: 2026-12-28. Estado: **PROPOSTO**. A decisão é do usuário: envolve a ADR 0001, já aceita, que não foi alterada.

## O problema

A ADR 0001, item 4, diz que `scripts/agent-scope-check.mjs` "não é barreira de segurança do runtime e não recebe novas responsabilidades de proteção". Desde os commits `bdba95b` (5A) e `ed30564` (5B), o script tem o subcomando `run`, que:

1. inicia o comando do agente dentro de um Job Object (Windows) ou de um namespace de PID (Linux);
2. encerra o que sobrar e confirma com o sistema que não resta processo;
3. só então lê os arquivos e pode devolver 0.

O item 3 é detecção. Os itens 1 e 2 controlam processos, o que a ADR não previa. Sem eles, porém, "sem violações" pode ser falso: um processo que continua vivo altera arquivos depois da leitura (alertas 6 e 7).

## Alternativas

| | A. Manter no verificador | B. Mover para outro script |
|---|---|---|
| Responsabilidades | O verificador executa, encerra, confere e responde | `agent-run.mjs` executa e encerra; o verificador só confere |
| Dependências | Nenhuma nova. O arquivo continua único, copiado inteiro para o snapshot e comparado com o commit-base | Dois arquivos para copiar e comparar. O verificador precisa confiar no resultado do outro |
| Impacto | Uma frase na ADR 0001 | Código, testes, cinco instruções do Codex, adaptadores e política |
| Risco | O script pode ser lido como barreira de proteção, e tende a crescer | Alguém pode rodar o verificador sem o executor e aceitar o resultado. A ligação entre os dois vira um ponto novo de falha |
| ADR 0001 | Precisa de emenda | Continua valendo como está |

**Recomendação: A**, com esta emenda, se você aceitar:

> O verificador pode encerrar o processo que ele mesmo iniciou, só para que a leitura final seja confiável. Continua sendo detecção auxiliar, e o runtime não depende dele.

O motivo é que a confirmação e a leitura precisam ser uma operação só. Separá-las recria a janela que os alertas 6 e 7 apontaram.

## O que o `run` não controla, em nenhuma das alternativas

- Trabalho entregue a outro serviço: Agendador de Tarefas, WMI, systemd, Docker.
- Processo que já existia antes, ou aberto fora do `run` pela mesma conta.
- Efeitos fora do repositório: rede, outros diretórios, serviços externos.
- Subagente do Codex aberto dentro da sessão do coordinator.
- Linux que proíbe namespaces a usuários comuns: o `run` recusa com saída 2 ([proposta para o CI](ci-namespaces-linux.md)).

O `run` com o Codex real só foi exercitado com `codex --version`. Uma tarefa com modelo **não foi testada**.
