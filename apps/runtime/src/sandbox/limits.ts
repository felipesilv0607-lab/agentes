/**
 * Limites de execução: fonte única para o Approval Service e o Sandbox Runner
 * (RV-B-M2, item c). Antes, a aprovação aceitava até 4 CPUs / 8 GiB e o runner
 * até 8 / 16 GiB, e só o runner exigia `workspaceMiB < memoryMiB`: um conjunto
 * de limites podia ser válido num lado e inválido no outro. Os tetos adotados são
 * os mais restritivos dos dois (os da aprovação). Mudá-los é decisão humana
 * (ADR 0004, seções 6.2 e 11; ADR 0006).
 */

export interface ExecutionLimits {
  readonly cpus: number;
  readonly memoryMiB: number;
  readonly pids: number;
  readonly timeoutSeconds: number;
  readonly workspaceMiB: number;
}

export const EXECUTION_LIMIT_KEYS = Object.freeze(["cpus", "memoryMiB", "pids", "timeoutSeconds", "workspaceMiB"] as const);

export const EXECUTION_LIMIT_CEILINGS: ExecutionLimits = Object.freeze({ cpus: 4, memoryMiB: 8192, pids: 4096, timeoutSeconds: 3600, workspaceMiB: 4096 });

const positiveIntUpTo = (value: unknown, max: number): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max;

/** `true` se todos os campos são inteiros positivos dentro dos tetos e o tmpfs cabe na memória. */
export function validExecutionLimits(limits: ExecutionLimits): boolean {
  for (const key of EXECUTION_LIMIT_KEYS) {
    if (!positiveIntUpTo(limits[key], EXECUTION_LIMIT_CEILINGS[key])) return false;
  }
  return limits.workspaceMiB < limits.memoryMiB; // tmpfs do workspace conta na memória do contêiner
}
