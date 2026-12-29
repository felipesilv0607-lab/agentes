/**
 * Anúncio do código de aprovação (Z22; revisão da PR #4, P7). O código só aparece num
 * terminal INTERATIVO: com a saída redirecionada (arquivo de log, serviço, pipe), ele ficaria
 * gravado e qualquer leitor do log poderia aprovar com o token de escrita. Sem terminal, o
 * runtime avisa que o código foi omitido; a aprovação fica impossível (falha fechada).
 * Módulo puro: quem chama informa se a saída é um terminal e onde escrever.
 */
export function createCodeAnnouncer(interactive: boolean, write: (line: string) => void): (executionId: string, code: string) => void {
  return (executionId, code) => {
    write(
      interactive
        ? `código de aprovação da execução ${executionId}: ${code} (uso único; o portão da S20 está fechado)`
        : `código de aprovação da execução ${executionId} OMITIDO: a saída não é um terminal interativo (Z22); a aprovação não é possível nesta sessão`,
    );
  };
}
