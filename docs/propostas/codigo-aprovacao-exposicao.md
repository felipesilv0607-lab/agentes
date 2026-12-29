# Proposta: exposição do código de aprovação (Z22)

**Estado:** PROPOSTO em 2026-12-28 por IA. Nada foi aplicado. Escolher uma alternativa é decisão do responsável e precisa sair antes de abrir a S20. Hoje o impacto é nulo: com a S20 fechada, a aprovação responde 423 mesmo com o código certo.

## O que existe

- O código tem 8 caracteres sorteados com `randomInt`, vale uma vez, expira com a janela de aprovação e aceita 5 tentativas.
- O runtime guarda só o resumo (`codeDigest`) e compara com `timingSafeEqual`.
- Ele só é escrito quando a saída é um terminal interativo (`execution/announce.ts`). Redirecionado para arquivo, serviço ou pipe, é omitido.
- Aprovar exige também o token de escrita, `Origin` válido e o hash do vínculo.

## Onde o código ainda aparece

| Lugar | Exposto? | Observação |
|---|---|---|
| Arquivo de log ou pipe | Não | Omitido sem TTY |
| Resposta HTTP, SSE, journal, dashboard | Não | O DTO não tem o campo; o painel só tem a caixa de digitação e a limpa ao enviar |
| Rolagem do terminal | **Sim** | Fica até a janela ser limpa |
| `script`, `tmux pipe-pane`, gravação de tela | **Sim** | Para o Node continuam sendo um TTY |
| Memória do processo | Só no momento do anúncio | Depois resta o resumo |

Quem lê a rolagem **e** tem o token de escrita aprova dentro da janela. Os dois ficam na mesma conta do sistema: o código protege contra um processo que só tenha o token, não contra uma conta comprometida.

## Alternativas

| | Como | Ganho | Custo |
|---|---|---|---|
| A. Manter | Nada muda; risco documentado no runbook | — | Código na rolagem até expirar |
| B. Tela alternativa | Mostrar o código no buffer alternativo do terminal e apagá-lo após uma tecla ou o prazo | Sai da rolagem comum | `script` e `tmux pipe-pane` ainda gravam; o runtime passa a ler o teclado |
| C. Confirmar no terminal | O painel pede; a pessoa digita no terminal do runtime os primeiros caracteres do hash exibido na tela | Nenhum segredo é exibido; gravar o terminal não ajuda | Muda Z22 e a rota de aprovação; exige terminal interativo |
| D. Notificação do sistema | Mostrar o código numa notificação do Windows | Fora do terminal | Fica na central de notificações; dependência do sistema |

**Recomendação:** A enquanto a S20 estiver fechada; C antes de abrir a etapa de escrita. C elimina o segredo em vez de escondê-lo. Como altera uma diretriz aprovada (Z22), precisa de emenda da ADR 0004.

**Testes exigidos por C:** réplica recusada; hash de outra execução recusado; sem TTY, aprovação impossível; duas execuções aguardando não se confundem; prazo esgotado durante a digitação.
