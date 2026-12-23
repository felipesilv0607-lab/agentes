/**
 * Ponto de entrada: `node src/main.ts` (Node 24, sem etapa de build).
 * Nunca registra o token, as chaves dos provedores nem variáveis de ambiente.
 */

import { isatty } from "node:tty";

import { startRuntime } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createCodeAnnouncer } from "./execution/announce.ts";
import { loadModelGatewayConfig } from "./models/config.ts";

async function main(): Promise<void> {
  let config;
  let modelGateway;
  try {
    config = loadConfig(process.env);
    modelGateway = loadModelGatewayConfig(process.env);
  } catch (error) {
    console.error(error instanceof ConfigError ? `configuração inválida: ${error.message}` : "configuração inválida");
    process.exitCode = 1;
    return;
  }

  // Z22: o código de aprovação aparece SÓ aqui, no terminal de quem iniciou o runtime, e só se
  // a saída for um terminal interativo (P7: nunca num log redirecionado).
  const runtime = await startRuntime(config, {
    modelGateway,
    announceExecutionCode: createCodeAnnouncer(isatty(1), (line) => console.log(line)),
  });
  const gateway = runtime.models.status();
  const configured = gateway.providers.filter((provider) => provider.configured).map((provider) => provider.id);
  console.log(
    `Agente.s runtime em ${runtime.url} | agentes no catálogo: ${runtime.catalog.ids.length} | execução de agentes: desativada (portão da S20 fechado; rotas de preparação ${runtime.execution ? "ligadas" : "desligadas"}) | isolamento: desativado` +
      ` | Model Gateway: ${gateway.enabled ? "ativado" : "desativado"} (provedores configurados: ${configured.length > 0 ? configured.join(", ") : "nenhum"}; sem rota HTTP)` +
      ` | persistência: ${runtime.journal ? `SQLite (journal na sequência ${runtime.journal.head().seq})` : "memória (perde tudo ao reiniciar)"}`,
  );

  if (runtime.execution?.recoveryState() === "failed") console.error("recuperação das execuções FALHOU na inicialização: nenhuma aprovação será aceita até reiniciar (fail-closed)");

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    runtime.close().then(
      () => console.log("runtime encerrado"),
      () => {
        process.exitCode = 1;
      },
    );
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch((error: unknown) => {
  console.error(`falha ao iniciar o runtime: ${error instanceof Error ? error.message : "erro desconhecido"}`);
  process.exitCode = 1;
});
