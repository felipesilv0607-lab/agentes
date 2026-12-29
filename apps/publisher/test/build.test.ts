import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parsePublicSnapshot } from "../../../packages/contracts/src/index.ts";
import { buildPublicSnapshot, floorTimestamp, uptimeBand } from "../src/build.ts";
import { PUBLISHER_ROOT, PublisherError } from "../src/config.ts";
import { scanForLeaks } from "../src/scan.ts";
import { PUBLISHER_VERSION } from "../src/version.ts";
import { collected, IDS, status, storedEvent } from "./helpers.ts";

const NOW = new Date("2026-11-24T18:07:31.456Z");

test("versão do Publisher coincide com package.json", () => {
  const pkg = JSON.parse(readFileSync(path.join(PUBLISHER_ROOT, "package.json"), "utf8")) as { version: string };
  assert.equal(PUBLISHER_VERSION, pkg.version);
});

test("arredondamento de horários e faixas de uptime", () => {
  assert.equal(floorTimestamp(NOW, 5 * 60_000), "2026-11-24T18:05:00Z");
  assert.equal(floorTimestamp("2026-11-24T11:00:42-03:00", 60_000), "2026-11-24T14:00:00Z");
  assert.deepEqual([0, 3599, 3600, 21_600, 86_400, 604_800].map(uptimeBand), ["<1h", "<1h", "1-6h", "6-24h", "1-7d", ">7d"]);
});

test("estado real sem eventos produz snapshot válido com os nove agentes em repouso e sem eventos inventados", () => {
  const { snapshot, serialized } = buildPublicSnapshot(collected(), { now: NOW });
  assert.deepEqual(parsePublicSnapshot(JSON.parse(serialized), IDS), snapshot);
  assert.equal(snapshot.publishedAt, "2026-11-24T18:05:00Z");
  assert.deepEqual(snapshot.agents.map((a) => a.status), Array(9).fill("resting"));
  assert.deepEqual(snapshot.events, { total: 0, byType: { task: 0, assignment: 0, execution: 0, result: 0, evidence: 0, review: 0, blocker: 0 }, recent: [] });
  assert.equal(snapshot.runtime.uptimeBand, "1-6h");
  assert.equal(snapshot.security.modelGateway, "disabled");
  assert.ok(serialized.endsWith("}\n"));
});

test("lista de permissão: currentTask, payload, IDs, contadores de recusa e modelos não saem", () => {
  const poisoned = collected({
    state: {
      ...collected().state,
      agents: IDS.map((id) => ({ id, status: id === "developer" ? "working" : "resting", currentTask: id === "developer" ? "Ler C:\\Users\\alguem\\segredo.txt e o prompt privado" : null, lastActivityAt: id === "developer" ? "2026-11-24T18:06:59Z" : null })),
    },
    status: status({
      modelGateway: { ...status().modelGateway, enabled: true, providers: [{ id: "ollama", configured: true, model: "modelo-privado" }, status().modelGateway.providers[1]!, status().modelGateway.providers[2]!], calls: { total: 5, failed: 1 } },
    }),
    events: [
      storedEvent(1, { actor_agent_id: "developer", payload: { state: "planned", segredo: "sk-ant-0123456789abcdefghijklmnop", nota: "alguem@example.com" } }),
      storedEvent(2, { actor_agent_id: "fulano@example.com", correlation_id: "/home/alguem/projeto", trace_id: "trace-privado" }),
    ],
  });
  const { snapshot, serialized } = buildPublicSnapshot(poisoned, { now: NOW });
  for (const forbidden of ["segredo", "prompt", "sk-ant", "example.com", "alguem", "event-1", "task-1", "trace-privado", "modelo-privado", "unauthorized", "currentTask", "payload"]) {
    assert.ok(!serialized.includes(forbidden), `vazou: ${forbidden}`);
  }
  assert.equal(snapshot.agents[1]?.status, "working");
  assert.equal(snapshot.agents[1]?.lastActivityAt, "2026-11-24T18:05:00Z", "limitado a publishedAt (arredondado a 5 min)");
  assert.deepEqual(snapshot.events.recent, [
    { type: "task", occurredAt: "2026-11-24T14:00:00Z", agentId: null },
    { type: "task", occurredAt: "2026-11-24T14:00:00Z", agentId: "developer" },
  ]);
  assert.equal(snapshot.events.byType.task, 2);
  assert.equal(snapshot.security.modelGateway, "enabled");
});

test("histórico resumido: no máximo 50 eventos, do mais recente para o mais antigo; total conta todos", () => {
  const events = Array.from({ length: 120 }, (_, i) => storedEvent(i + 1, { occurred_at: `2026-11-24T${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00Z` }));
  const { snapshot } = buildPublicSnapshot(collected({ events }), { now: NOW });
  assert.equal(snapshot.events.total, 120);
  assert.equal(snapshot.events.recent.length, 50);
  assert.equal(snapshot.events.recent[0]?.occurredAt, "2026-11-24T11:59:00Z");
});

test("valor protegido (token, raiz do repositório) no snapshot é recusado pela varredura", () => {
  assert.throws(
    () => buildPublicSnapshot(collected(), { now: NOW, protectedValues: ["coordinator-developer"].concat(["agentes-publisher"]) }),
    (error: unknown) => error instanceof PublisherError && /varredura/.test(error.message),
  );
});

test("estado com agente fora do catálogo ou faltando falha fechado", () => {
  const missing = collected({ state: { ...collected().state, agents: collected().state.agents.slice(1) } });
  assert.throws(() => buildPublicSnapshot(missing, { now: NOW }), PublisherError);
});

test("varredura detecta padrões de segredo, e-mail e caminhos sem repetir o valor", () => {
  const cases = ["C:\\\\Users\\\\x", "\"/home/x/y\"", "a@b.io", "Bearer abcdefghijkl", ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "), ["-----BEGIN PGP", "PRIVATE KEY BLOCK-----"].join(" "), ["PuTTY-User-Key", "File-3: ssh-rsa"].join("-"), "ghp_abcdefghijklmnopqrstuvwxyz012345", "\\\\servidor\\share"];
  for (const text of cases) {
    const reasons = scanForLeaks(text);
    assert.ok(reasons.length > 0, text);
    assert.ok(reasons.every((reason) => !reason.includes(text)), text);
  }
  assert.deepEqual(scanForLeaks(JSON.stringify({ id: "developer", at: "2026-11-24T18:05:00Z" })), []);
  assert.deepEqual(scanForLeaks("x", { protectedValues: ["abc"] }), [], "valores curtos não geram falso positivo");
});

test("C-08: identificação da máquina é procurada como palavra inteira", () => {
  const text = JSON.stringify({ id: "developer", status: "resting", collector: "agentes-publisher" });
  assert.deepEqual(scanForLeaks(text, { machineWords: ["developer"] }).length, 1, "palavra inteira presente é recusada");
  assert.deepEqual(scanForLeaks(text, { machineWords: ["agentes"] }), [], "trecho de outra palavra não é falso positivo");
  assert.deepEqual(scanForLeaks(text, { machineWords: ["runtime-pc"] }), []);
});

test("S-08: diretório de ensaio só em apps/publisher/out ou fora do repositório", async () => {
  const { validateOutDir, REPO_ROOT: root } = await import("../src/config.ts");
  const os = await import("node:os");
  assert.ok(validateOutDir(path.join(root, "apps", "publisher", "out")).endsWith("out"));
  assert.ok(validateOutDir(path.join(os.tmpdir(), "snap")));
  for (const bad of [path.join(root, "apps", "dashboard", "public"), root, path.join(root, "docs")]) {
    assert.throws(() => validateOutDir(bad), PublisherError, bad);
  }
});

test("inspeção visual (regressão): horários públicos nunca ficam depois de publishedAt", () => {
  const data = collected({
    state: { ...collected().state, agents: IDS.map((id) => ({ id, status: "resting", currentTask: null, lastActivityAt: id === "developer" ? "2026-11-24T18:09:59Z" : null })) },
    events: [storedEvent(1, { occurred_at: "2026-11-24T18:08:00Z" }), storedEvent(2, { occurred_at: "2030-01-01T00:00:00Z" })],
  });
  const { snapshot } = buildPublicSnapshot(data, { now: new Date("2026-11-24T18:09:59Z") });
  assert.equal(snapshot.publishedAt, "2026-11-24T18:05:00Z");
  assert.equal(snapshot.agents[1]?.lastActivityAt, "2026-11-24T18:05:00Z");
  assert.deepEqual(snapshot.events.recent.map((e) => e.occurredAt), ["2026-11-24T18:05:00Z", "2026-11-24T18:05:00Z"]);
});

test("S2-03: diretório '..nome' dentro do repositório não passa como externo", async () => {
  const { validateOutDir, REPO_ROOT: root } = await import("../src/config.ts");
  assert.throws(() => validateOutDir(path.join(root, "..dados")), PublisherError);
  assert.throws(() => validateOutDir(path.join(root, "apps", "..x")), PublisherError);
});
