/**
 * Varredura final do snapshot serializado antes de gravá-lo. Segunda camada,
 * depois da lista de permissão e do parser estrito: se algo parecido com
 * segredo, caminho local, e-mail ou identificação da máquina aparecer no texto,
 * o snapshot é recusado (falha fechada).
 */

import os from "node:os";

const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/-{4,5} ?BEGIN (?:[A-Z0-9]+ ){0,5}PRIVATE KEY(?: BLOCK)? ?-{4,5}|\bPuTTY-User-Key-File-\d|\bAGE-SECRET-KEY-1[A-Z0-9]{20,}/, "chave privada"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/, "chave de API"],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_/, "token do GitHub"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, "chave AWS"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, "token do Slack"],
  // Mesmos formatos de `scripts/secret-scan.mjs`; a paridade é conferida em `scripts/secret-scan.test.mjs`.
  [/\bglpat-[A-Za-z0-9_-]{20,}/, "token do GitLab"],
  [/\bhf_[A-Za-z0-9]{30,}\b/, "token do Hugging Face"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "chave de API (Google)"],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/, "webhook do Slack"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/, "chave de API (SendGrid)"],
  [/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/, "chave da Stripe"],
  [/\bnpm_[A-Za-z0-9]{36}\b/, "token do npm"],
  [/AccountKey=[A-Za-z0-9+/]{80,}={0,2}/, "chave do Azure Storage"],
  [/\beyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10}/, "token JWT"],
  [/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]{1,256}:[^\s/@]{6,512}@[^\s/]/i, "URL com senha"],
  [/\bBearer\s+\S{8,}/i, "token Bearer"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "e-mail"],
  [/\b[A-Za-z]:(?:\\\\|\\|\/)/, "caminho absoluto do Windows"],
  [/(?:^|["\s])\/(?:home|Users|root|etc|var|tmp)\//, "caminho absoluto"],
  [/\\\\[A-Za-z0-9._-]+\\/, "caminho de rede"],
];

export interface ScanOptions {
  /** Valores exatos proibidos (token, raiz do repositório, diretório de saída…), procurados como trecho. */
  protectedValues?: readonly string[];
  /**
   * Identificação da máquina (hostname, usuário, diretório pessoal), procurada
   * como PALAVRA inteira: uma máquina chamada "developer" ou "runtime" não deve
   * ser confundida com os ids e enums do snapshot (revisão C-08).
   */
  machineWords?: readonly string[];
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Valores da máquina que nunca podem aparecer: hostname, usuário e diretório pessoal. */
export function machineValues(): string[] {
  const values: string[] = [];
  try {
    values.push(os.hostname(), os.userInfo().username, os.homedir());
  } catch {
    // Sem informação do sistema: a varredura por padrões continua valendo.
  }
  return values;
}

/** Lista de motivos de recusa (vazia = pode gravar). Nunca repete o valor encontrado. */
export function scanForLeaks(serialized: string, options: ScanOptions = {}): string[] {
  const reasons: string[] = [];
  const lower = serialized.toLowerCase();
  for (const value of options.protectedValues ?? []) {
    // Valores curtos demais (ex.: nome de usuário de 3 letras) gerariam falso positivo em palavras comuns.
    if (value.length >= 6 && lower.includes(value.toLowerCase())) reasons.push("valor protegido (token, caminho, hostname ou usuário)");
  }
  for (const value of options.machineWords ?? []) {
    if (value.length < 3) continue;
    const word = new RegExp(`(?:^|[^A-Za-z0-9_-])${escapeRegExp(value)}(?:$|[^A-Za-z0-9_-])`, "i");
    if (word.test(serialized)) reasons.push("identificação da máquina (hostname, usuário ou diretório pessoal)");
  }
  for (const [pattern, label] of PATTERNS) if (pattern.test(serialized)) reasons.push(label);
  return [...new Set(reasons)];
}
