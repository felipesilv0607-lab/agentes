/**
 * Guarda do proxy local (ADR 0003, V19; K9, K11): lista fechada do chat, origem fixa,
 * `Sec-Fetch-Site` obrigatório em POST, escolha do token por rota e logs sem URL.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { classifyProxyRequest, isAllowedProxyRequest, MAX_CHAT_BODY_BYTES, PROXY_ERROR_LINE, withRedactedProxyErrors } from "../proxyGuard.ts";
import type { ProxyRequestLike } from "../proxyGuard.ts";

const PORT = 5173;
const ON = { chatEnabled: true, port: PORT };
const OFF = { chatEnabled: false, port: PORT };
const CID = "conv_00000000-0000-4000-8000-000000000001";
const TID = "task_00000000-0000-4000-8000-000000000002";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const getReq = (url: string, extra: Record<string, string> = {}): ProxyRequestLike => ({
  method: "GET",
  url: `/runtime-api${url}`,
  headers: { host: HOST, "x-agentes-dashboard": "1", ...extra },
});
const postReq = (url: string, extra: Record<string, string | undefined> = {}): ProxyRequestLike => ({
  method: "POST",
  url: `/runtime-api${url}`,
  headers: { host: HOST, "x-agentes-dashboard": "1", origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": "20", ...extra },
});

test("IDs de teste estão no formato do contrato", async () => {
  const { isConversationId, isTaskId } = await import("../../../packages/contracts/src/chat.ts");
  assert.ok(isConversationId(CID), "CID");
  assert.ok(isTaskId(TID), "TID");
});

test("observabilidade: só GET, token de LEITURA; o stream recebe o token de escrita só com o chat ligado", () => {
  for (const options of [ON, OFF]) {
    for (const path of ["/api/status", "/api/agents", "/api/state", "/api/events?limit=5"]) {
      assert.deepEqual(classifyProxyRequest(getReq(path), options), { allowed: true, token: "read", chat: false }, path);
    }
    assert.equal(classifyProxyRequest({ ...getReq("/api/status"), method: "POST" }, options).allowed, false);
  }
  assert.deepEqual(classifyProxyRequest(getReq("/api/events/stream"), ON), { allowed: true, token: "write", chat: false });
  assert.deepEqual(classifyProxyRequest(getReq("/api/events/stream"), OFF), { allowed: true, token: "read", chat: false });
  // Compatibilidade da regra antiga.
  assert.equal(isAllowedProxyRequest(getReq("/api/status")), true);
});

test("chat: lista fechada de rotas e métodos, sempre com o token de ESCRITA", () => {
  const allowed: [string, "GET" | "POST"][] = [
    ["/api/conversations", "GET"],
    ["/api/conversations", "POST"],
    [`/api/conversations/${CID}`, "GET"],
    [`/api/conversations/${CID}/messages`, "GET"],
    [`/api/conversations/${CID}/messages`, "POST"],
    [`/api/conversations/${CID}/tasks`, "GET"],
    [`/api/conversations/${CID}/tasks/${TID}`, "GET"],
    [`/api/conversations/${CID}/tasks/${TID}/plan`, "GET"],
    [`/api/conversations/${CID}/tasks/${TID}/cancel`, "POST"],
    ["/api/tasks", "GET"],
  ];
  for (const [path, method] of allowed) {
    const req = method === "GET" ? getReq(path) : postReq(path);
    assert.deepEqual(classifyProxyRequest(req, ON), { allowed: true, token: "write", chat: true }, `${method} ${path}`);
    // Chat desligado no processo do Vite: nenhuma rota de chat passa, em nenhum método.
    assert.deepEqual(classifyProxyRequest(req, OFF), { allowed: false }, `chat desligado: ${method} ${path}`);
  }
});

test("chat: rotas fora da lista, métodos errados e IDs inválidos → recusa (nunca aprovação nem execução)", () => {
  const refused: ProxyRequestLike[] = [
    postReq(`/api/conversations/${CID}/tasks/${TID}/approve`),
    postReq(`/api/conversations/${CID}/tasks/${TID}/execute`),
    postReq("/api/chat"),
    postReq("/api/tasks"),
    postReq(`/api/conversations/${CID}`),
    postReq(`/api/conversations/${CID}/tasks/${TID}/plan`),
    { ...getReq(`/api/conversations/${CID}/tasks/${TID}/cancel`) },
    { ...postReq("/api/conversations"), method: "PUT" },
    { ...postReq("/api/conversations"), method: "DELETE" },
    postReq("/api/conversations/nao-e-um-id/messages"),
    postReq(`/api/conversations/${CID}/../../api/x`),
    postReq(`/api/conversations/${CID}/messages/`),
    postReq(`/api/conversations/${CID.toUpperCase()}/messages`),
    postReq("/api/conversations?x=1"),
  ];
  for (const req of refused) assert.equal(classifyProxyRequest(req, ON).allowed, false, `${req.method} ${req.url}`);
});

test("K9: POST de chat exige Origin fixa e Sec-Fetch-Site same-origin; Host forjado recusado", () => {
  const path = "/api/conversations";
  const cases: [string, Record<string, string | undefined>][] = [
    ["sem Origin", { origin: undefined }],
    ["Origin de outra porta", { origin: "http://127.0.0.1:3000" }],
    ["Origin localhost", { origin: `http://localhost:${PORT}` }],
    ["Origin com Host forjado (DNS rebinding)", { host: `evil.example:${PORT}`, origin: `http://evil.example:${PORT}` }],
    ["Host forjado sem Origin", { host: `evil.example:${PORT}` }],
    ["sem Sec-Fetch-Site", { "sec-fetch-site": undefined }],
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }],
    ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site" }],
    ["Sec-Fetch-Site none", { "sec-fetch-site": "none" }],
    ["sem cabeçalho do dashboard", { "x-agentes-dashboard": undefined }],
    ["cabeçalho do dashboard errado", { "x-agentes-dashboard": "true" }],
    ["text/plain", { "content-type": "text/plain" }],
    ["form", { "content-type": "application/x-www-form-urlencoded" }],
    ["sem Content-Type", { "content-type": undefined }],
    ["sem Content-Length", { "content-length": undefined }],
    ["Content-Length acima de 32 KiB", { "content-length": String(MAX_CHAT_BODY_BYTES + 1) }],
    ["Content-Length inválido", { "content-length": "-1" }],
    ["Transfer-Encoding", { "transfer-encoding": "chunked" }],
  ];
  for (const [label, extra] of cases) {
    const req = postReq(path, extra);
    for (const key of Object.keys(req.headers)) if (req.headers[key] === undefined) delete req.headers[key];
    assert.equal(classifyProxyRequest(req, ON).allowed, false, label);
  }
  assert.equal(classifyProxyRequest(postReq(path, { "content-length": String(MAX_CHAT_BODY_BYTES) }), ON).allowed, true, "32 KiB exatos");
  assert.equal(classifyProxyRequest(postReq(path, { "content-type": "application/json; charset=utf-8" }), ON).allowed, true, "charset");
  // Origin em lista (cabeçalho repetido) é recusada.
  assert.equal(classifyProxyRequest({ ...postReq(path), headers: { ...postReq(path).headers, origin: [ORIGIN, ORIGIN] } }, ON).allowed, false);
  // GET de chat: Origin e Sec-Fetch-Site opcionais, mas se presentes precisam ser os esperados; Host fixo.
  assert.equal(classifyProxyRequest(getReq(path, { origin: "http://localhost:3000" }), ON).allowed, false);
  assert.equal(classifyProxyRequest(getReq(path, { "sec-fetch-site": "cross-site" }), ON).allowed, false);
  assert.equal(classifyProxyRequest(getReq(path, { host: `localhost:${PORT}` }), ON).allowed, false);
  // Porta ainda desconhecida: chat recusado (falha fechada).
  assert.equal(classifyProxyRequest(getReq(path), { chatEnabled: true, port: undefined }).allowed, false);
});

test("S2-01: variações de prefixo e caixa nunca são tratadas como rota de chat", () => {
  for (const url of ["/runtime-apiapi/conversations", "/RUNTIME-API/api/conversations", "/Runtime-Api/api/conversations", "/runtime-api", "/api/conversations"]) {
    assert.equal(classifyProxyRequest({ ...postReq(""), url }, ON).allowed, false, url);
  }
});

test("K11: linhas de erro de proxy viram texto fixo, sem URL, pilha ou objeto do erro", () => {
  const lines: [string, unknown][] = [];
  const logger = withRedactedProxyErrors({
    error: (msg: string, options?: unknown) => void lines.push([msg, options]),
    warn: (msg: string, options?: unknown) => void lines.push([msg, options]),
    warnOnce: (msg: string, options?: unknown) => void lines.push([msg, options]),
  });
  const url = `/runtime-api/api/conversations/${CID}/messages`;
  logger.error(`\u001b[31mhttp proxy error: ${url}\u001b[39m\nError: connect ECONNREFUSED 127.0.0.1:8787\n    at x`, { timestamp: true, error: new Error(url) });
  logger.warn(`ws proxy error: ${url}`);
  logger.error("outra mensagem");
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], [PROXY_ERROR_LINE, { timestamp: true }]);
  assert.deepEqual(lines[1], [PROXY_ERROR_LINE, { timestamp: true }]);
  assert.deepEqual(lines[2], ["outra mensagem", undefined]);
  assert.equal(JSON.stringify(lines).includes(CID), false);
  assert.equal(JSON.stringify(lines).includes("8787"), false);
});

test("M-1: stream com o token de escrita só na origem fixa (K9); fora dela, token de leitura", () => {
  const local = { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` };
  assert.deepEqual(classifyProxyRequest(getReq("/api/events/stream", local), ON), { allowed: true, token: "read", chat: false });
  assert.deepEqual(classifyProxyRequest(getReq("/api/events/stream", { origin: ORIGIN }), ON), { allowed: true, token: "write", chat: false });
  assert.deepEqual(classifyProxyRequest(getReq("/api/events/stream"), { chatEnabled: true, port: undefined }), { allowed: true, token: "read", chat: false });
  // A mesma origem `localhost` é recusada nas rotas de chat.
  assert.equal(classifyProxyRequest(getReq("/api/conversations", local), ON).allowed, false);
});

test("B-1: caminho não canônico e espaço de nomes do chat fora da lista são recusados (nunca token de leitura)", () => {
  for (const options of [ON, OFF]) {
    for (const path of [
      "//api/conversations",
      "/api//conversations",
      "/api\\conversations",
      `/api/conversations/${CID}//messages`,
      "/api/./status",
      "/api/../api/status",
      "/api/%2e%2e/status",
      "/api/conversations/conv_x",
      `/api/conversations/${CID}/tasks/bad/plan`,
      `/api/conversations/${CID}/tasks/${TID}/approve`,
      "/api/tasks/",
      `/api/tasks/${TID}`,
      "/api/conversations/",
      "/api/status/",
    ]) {
      assert.deepEqual(classifyProxyRequest(getReq(path), options), { allowed: false }, path);
    }
  }
});
