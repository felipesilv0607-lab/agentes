/**
 * Datas da execução (F10): sempre com dia, mês, ano, hora e fuso, para que o prazo de
 * aprovação e o histórico não fiquem ambíguos entre dias ou fusos. Data inválida não vira
 * "Invalid Date" na tela.
 */
const BASE: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" };

export function formatExecutionDate(iso: string, options: { seconds?: boolean; timeZone?: string } = {}): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "data inválida";
  return date.toLocaleString("pt-BR", { ...BASE, ...(options.seconds === true ? { second: "2-digit" } : {}), ...(options.timeZone !== undefined ? { timeZone: options.timeZone } : {}) });
}
