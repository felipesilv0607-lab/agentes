/**
 * Proxy local REAL do Vite (modo `runtime`) contra o runtime real, ambos em
 * portas efêmeras: guarda de origem, injeção do token só no servidor e
 * propagação da queda do runtime para o stream do navegador.
 */

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";

import { createServer } from "vite";


const TOKEN = "teste-proxy-token-0123456789abcdefghijklmnopqrstu";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Porta livre em loopback (o runtime em processo separado não aceita porta 0). */
async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("proxy do Vite: guarda, token só no servidor e queda ABRUPTA do runtime encerra o stream", async () => {
  // Runtime em processo separado, derrubado com SIGKILL: o socket cai no meio do
  // stream, sem encerramento limpo (revisão C2-03; sem o tratamento de queda no
  // proxy o stream ficava aberto indefinidamente — verificado em 2026-11-24).
  const port = await freePort();
  const runtimeDir = path.resolve(root, "../runtime");
  const child = spawn(process.execPath, ["src/main.ts"], { cwd: runtimeDir, env: { ...process.env, AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_PORT: String(port) }, stdio: "ignore" });
  const runtimeUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${runtimeUrl}/health`)).ok) break;
    } catch {
      // ainda iniciando
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const runtime = { close: async () => void child.kill("SIGKILL") };
  process.env.AGENTES_RUNTIME_TOKEN = TOKEN;
  process.env.AGENTES_RUNTIME_URL = runtimeUrl;
  const server = await createServer({ root, configFile: path.join(root, "vite.config.ts"), mode: "runtime", logLevel: "silent", server: { port: 0, strictPort: false, hmr: false } });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/runtime-api`;
  const ok = { "x-agentes-dashboard": "1" };
  try {
    assert.equal((await fetch(`${base}/api/status`)).status, 403, "sem o cabeçalho do dashboard");
    assert.equal((await fetch(`${base}/api/status`, { headers: { ...ok, origin: "http://localhost:3000" } })).status, 403, "outra origem");
    assert.equal((await fetch(`${base}/api/status`, { headers: { ...ok, "sec-fetch-site": "cross-site" } })).status, 403, "cross-site");
    // S2-01: variações do prefixo nunca chegam ao runtime com o token.
    const root = base.slice(0, -"/runtime-api".length);
    for (const variant of ["/runtime-apiapi/status", "/runtime-apiX/api/status", "/RUNTIME-API/api/status", "/Runtime-Api/api/status"]) {
      for (const headers of [{}, ok, { ...ok, origin: "http://localhost:3000" }]) {
        const response = await fetch(`${root}${variant}`, { headers });
        const text = await response.text();
        assert.notEqual(response.status, 200, `${variant} ${JSON.stringify(headers)}`);
        assert.ok(!text.includes("schemaVersion"), `${variant}: dados do runtime vazaram`);
      }
    }
    const status = await fetch(`${base}/api/status`, { headers: ok });
    assert.equal(status.status, 200);
    assert.ok(!(await status.text()).includes(TOKEN), "token nunca volta ao cliente");

    const stream = await fetch(`${base}/api/events/stream`, { headers: ok });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    await reader.read(); // primeiro pedaço (retry/snapshot)
    const started = Date.now();
    await runtime.close();
    let ended = false;
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
      ended = true;
    } catch {
      ended = true;
    }
    assert.ok(ended && Date.now() - started < 5000, "o stream do navegador termina logo após a queda do runtime");
  } finally {
    await server.close();
    await runtime.close().catch(() => undefined);
    delete process.env.AGENTES_RUNTIME_TOKEN;
    delete process.env.AGENTES_RUNTIME_URL;
  }
});

test("S2-02/S2-04: modo runtime recusa vite preview e escuta fora de loopback", async () => {
  const { preview } = await import("vite");
  process.env.AGENTES_RUNTIME_TOKEN = TOKEN;
  try {
    await assert.rejects(preview({ root, configFile: path.join(root, "vite.config.ts"), mode: "runtime", logLevel: "silent", preview: { port: 0 } }), /vite preview/);
    await assert.rejects(
      (async () => {
        const server = await createServer({ root, configFile: path.join(root, "vite.config.ts"), mode: "runtime", logLevel: "silent", server: { host: "0.0.0.0", port: 0, strictPort: false, hmr: false } });
        await server.close();
      })(),
      /loopback/,
    );
  } finally {
    delete process.env.AGENTES_RUNTIME_TOKEN;
  }
});
