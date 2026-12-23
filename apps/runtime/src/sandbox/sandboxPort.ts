/**
 * Porta do Coordinator para o Sandbox Runner (5B.6 + M1). NÃO é montada pela produção:
 * Z15 vale (sem comandos), a guarda F5 mantém `dockerRunner.ts` inalcançável a partir dos
 * pontos de entrada, e só os testes no Docker real a usam.
 *
 * O sinal da execução vai até o runner; a parada é informada como o motor a CONFIRMOU.
 */

import type { SandboxPort } from "../execution/coordinator.ts";
import { removeOrphanSandboxes, runInSandbox } from "./dockerRunner.ts";
import type { TarReadLimits } from "./tar.ts";

export interface DockerSandboxPortOptions {
  /** `nome@sha256:<64 hex>` (sem pull). */
  readonly image: string;
  readonly maxOutputBytes: number;
  readonly readLimits: TarReadLimits;
}

export function createDockerSandboxPort(options: DockerSandboxPortOptions): SandboxPort {
  const at = options.image.lastIndexOf("@");
  const imageDigest = at < 0 ? "" : options.image.slice(at + 1);
  if (!/^sha256:[0-9a-f]{64}$/.test(imageDigest)) throw new Error("imagem do sandbox precisa estar fixada por digest");
  const port: SandboxPort = {
    imageDigest,
    async run(argv, input, limits, signal) {
      const result = await runInSandbox({ enabled: true, image: options.image, input, command: argv, limits, maxOutputBytes: options.maxOutputBytes, readLimits: options.readLimits, signal });
      return { status: result.status, exitCode: result.agentExitCode, stop: result.stop, removal: result.removal };
    },
    removeOrphans: () => removeOrphanSandboxes(),
  };
  return Object.freeze(port);
}
