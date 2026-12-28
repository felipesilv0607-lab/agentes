import { defineConfig, searchForWorkspaceRoot } from "vite";
import type { IncomingMessage } from "node:http";
import type { Plugin, ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyProxyRequest, DASHBOARD_REQUEST_HEADER, withRedactedProxyErrors } from "./proxyGuard.ts";
import type { ProxyDecision, ProxyGuardOptions } from "./proxyGuard.ts";

const localSecurityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const dashboardRoot = path.dirname(fileURLToPath(import.meta.url));
/** Contratos compartilhados (TypeScript puro), importados pelo dashboard. */
const contractsDir = path.resolve(dashboardRoot, "../../packages/contracts/src");

/** Prefixo do proxy local (mesma origem do Vite). Deve coincidir com `LOCAL_PROXY_PREFIX` de `proxyGuard.ts`. */
const LOCAL_PROXY_PREFIX = "/runtime-api";

/**
 * Estado da guarda no modo LOCAL: chat ligado no processo do Vite e porta real em que o
 * servidor escuta (K9: a origem esperada vem daqui, nunca do `Host` recebido).
 */
const guardOptions: ProxyGuardOptions = { chatEnabled: false, port: undefined };
/**
 * Decisão tomada no `bypass`, que vê a URL original: no `proxyReq` o Vite já reescreveu
 * `req.url` (sem o prefixo). Sem decisão registrada, nenhum token é injetado (falha fechada).
 */
const decisions = new WeakMap<IncomingMessage, ProxyDecision>();
/** Contexto do proxy: regex (chave iniciada por ^), exige a barra depois do prefixo. */
const LOCAL_PROXY_CONTEXT = "^/runtime-api/";
const DEFAULT_RUNTIME_URL = "http://127.0.0.1:8787";

/**
 * URL pública dos dados (modo `published`): https, sem credenciais, consulta
 * ou fragmento. Devolve a origem, usada na CSP (`connect-src`).
 */
function publicDataOrigin(raw: string | undefined): string {
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    throw new Error("modo published exige VITE_AGENTES_PUBLIC_DATA_URL (https) com a URL do repositório público de dados");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("VITE_AGENTES_PUBLIC_DATA_URL precisa ser https, sem credenciais, consulta ou fragmento");
  }
  return url.origin;
}

/** Runtime alvo do proxy local: somente http em loopback. */
function runtimeTarget(raw: string | undefined): string {
  const url = new URL(raw || DEFAULT_RUNTIME_URL);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.pathname !== "/" || url.username || url.password) {
    throw new Error("AGENTES_RUNTIME_URL precisa ser http em loopback, sem caminho");
  }
  return url.origin;
}

/**
 * Proxy do modo `runtime` (fonte LOCAL) (somente `vite` em desenvolvimento, escutando em
 * 127.0.0.1). O token do runtime é lido de `AGENTES_RUNTIME_TOKEN` (SEM prefixo
 * VITE_, portanto nunca exposto ao código do navegador) e injetado aqui, no
 * lado do servidor. O navegador nunca vê o token. Escritas (POST) só passam nas
 * rotas de chat da lista fechada de `proxyGuard.ts`, com o chat ligado.
 */
function localRuntimeProxy(): Record<string, ProxyOptions> {
  const token = process.env.AGENTES_RUNTIME_TOKEN;
  // Token de escrita do chat (ADR 0003, seção 5.5): também sem prefixo VITE_, só no servidor.
  // Usado somente nas rotas de chat da lista fechada e no stream; nunca nas demais.
  const writeToken = process.env.AGENTES_RUNTIME_CHAT_ENABLED === "true" ? process.env.AGENTES_RUNTIME_WRITE_TOKEN : undefined;
  guardOptions.chatEnabled = Boolean(writeToken);
  // 5B.7: rotas de execução só com o chat E o flag próprio (mesmo nome do runtime); ausente = desligado.
  guardOptions.executionEnabled = guardOptions.chatEnabled && process.env.AGENTES_RUNTIME_EXECUTION_ENABLED === "true";
  const target = runtimeTarget(process.env.AGENTES_RUNTIME_URL);
  if (!token) {
    console.warn("[agentes] AGENTES_RUNTIME_TOKEN ausente: o runtime recusará as requisições do proxy (o dashboard mostrará o aviso).");
  }
  if (writeToken !== undefined && writeToken === token) {
    throw new Error("AGENTES_RUNTIME_WRITE_TOKEN precisa ser diferente de AGENTES_RUNTIME_TOKEN");
  }
  return {
    // Regex ancorada com a barra: `/runtime-apiXYZ` NÃO é encaminhado (revisão
    // S2-01: com a chave em texto, o proxy casava por prefixo e a guarda montada
    // no connect não cobria `/runtime-apiapi/...`).
    [LOCAL_PROXY_CONTEXT]: {
      target,
      changeOrigin: true,
      rewrite: (requestPath) => requestPath.replace(/^\/runtime-api(?=\/)/, ""),
      // Segunda barreira, no próprio proxy, com a mesma regra da guarda: pedido
      // não permitido não é encaminhado (404), mesmo que a guarda seja contornada.
      bypass: (req) => {
        const decision = classifyProxyRequest(req, guardOptions);
        decisions.set(req, decision);
        return decision.allowed ? undefined : false;
      },
      configure(proxy) {
        proxy.on("proxyReq", (proxyReq, req) => {
          // A origem já foi conferida por `localProxyGuard`; o runtime não recebe
          // Origin nem o cabeçalho de marcação do dashboard.
          proxyReq.removeHeader("origin");
          proxyReq.removeHeader(DASHBOARD_REQUEST_HEADER);
          proxyReq.removeHeader("cookie");
          proxyReq.removeHeader("authorization");
          // Token escolhido pela mesma decisão da guarda: escrita só no chat e no stream.
          const decision = decisions.get(req);
          const chosen = decision?.allowed ? (decision.token === "write" ? writeToken : token) : undefined;
          if (chosen) proxyReq.setHeader("authorization", `Bearer ${chosen}`);
        });
        // Se o runtime cair no meio de uma resposta (ex.: stream SSE), encerra a
        // conexão com o navegador. Sem isso o proxy mantém o stream aberto e o
        // dashboard só percebe a queda pelo watchdog (45 s) — verificado na
        // inspeção visual de 2026-11-24.
        proxy.on("proxyRes", (proxyRes, _req, res) => {
          proxyRes.on("close", () => {
            if (!proxyRes.complete && !res.writableEnded) res.destroy();
          });
        });
      },
    },
  };
}

/**
 * Middleware instalado ANTES do proxy (os middlewares de `configureServer`
 * rodam antes dos internos do Vite): recusa com 403 todo pedido a
 * `/runtime-api` que não seja GET de mesma origem com o cabeçalho próprio do
 * dashboard. Impede que outras páginas abertas no navegador usem o proxy,
 * que injeta o token (revisão S-01/S-02). Ver `proxyGuard.ts`.
 */
function localProxyGuard(): Plugin {
  return {
    name: "agentes-local-proxy-guard",
    apply: "serve",
    // O proxy injeta o token: o servidor só pode escutar em loopback. Recusa
    // `--host`, `0.0.0.0` ou IP de rede (revisão S2-04). Em `configResolved`,
    // antes de o Vite abrir watcher ou porta.
    configResolved(config) {
      // K11: erros de proxy sem URL (IDs de conversa e de tarefa) nem pilha. O proxy do Vite usa
      // este mesmo objeto `config.logger` ao registrar o erro; o nível de log continua valendo.
      withRedactedProxyErrors(config.logger);
      const host = config.server.host;
      if (host !== undefined && !(typeof host === "string" && ["127.0.0.1", "localhost", "::1"].includes(host))) {
        throw new Error("modo runtime (fonte LOCAL): o servidor de desenvolvimento precisa escutar somente em loopback (não use --host)");
      }
    },
    configureServer(server) {
      // K9: a porta real (inclusive com `--port` ou porta 0) define a origem esperada.
      const updatePort = (): void => {
        const address = server.httpServer?.address();
        guardOptions.port = address && typeof address === "object" ? address.port : undefined;
      };
      server.httpServer?.on("listening", updatePort);
      // Sem caminho de montagem: a guarda olha TODA requisição cujo caminho
      // comece com /runtime-api, sem diferenciar caixa — um superconjunto do
      // que o proxy (regex `^/runtime-api/`) encaminha (revisão S2-01).
      server.middlewares.use((req, res, next) => {
        if (!(req.url ?? "").toLowerCase().startsWith(LOCAL_PROXY_PREFIX)) return next();
        if (classifyProxyRequest(req, guardOptions).allowed) return next();
        res.statusCode = 403;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.end('{"error":"proxy-request-not-allowed"}');
      });
    },
  };
}

// O GitHub Pages não permite cabeçalhos HTTP personalizados; por isso a CSP do
// build publicado é entregue por <meta http-equiv>. Limitações da meta tag:
// `frame-ancestors`, `report-uri` e `sandbox` são ignoradas pelos navegadores,
// logo não há proteção contra clickjacking no Pages. Aplicada somente no build:
// o servidor de desenvolvimento do Vite usa scripts inline (React Refresh).
// `connect-src`: 'self' (DEMO) ou 'self' + a origem dos dados públicos (PUBLICADO).
// Nunca inclui 127.0.0.1/localhost: o site publicado não alcança o computador local.
function buildContentSecurityPolicy(connectSrc: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "upgrade-insecure-requests",
  ].join("; ");
}

function contentSecurityPolicyMeta(policy: string): Plugin {
  return {
    name: "agentes-csp-meta",
    apply: "build",
    transformIndexHtml() {
      return [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: policy },
          // Antes dos scripts, para valer para eles. Fica antes de <meta charset>,
          // que precisa continuar nos primeiros 1024 bytes: manter a política curta.
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

export default defineConfig(({ command, mode, isPreview }) => {
  // O modo runtime (fonte LOCAL) é exclusivo do servidor de desenvolvimento: um build local
  // levaria o caminho do proxy ao bundle e não teria quem injetasse o token.
  if (command === "build" && mode === "runtime") {
    throw new Error("o modo runtime (fonte LOCAL) é somente para `npm run dev:local`; builds aceitam os modos demo (padrão) e published");
  }
  // `vite preview` herdaria o proxy (com token) sem a guarda, que só existe no
  // servidor de desenvolvimento (revisão S2-02).
  if (isPreview && mode === "runtime") {
    throw new Error("o modo runtime (fonte LOCAL) não pode ser usado com `vite preview`; use `npm run dev:local`");
  }
  const localRuntime = command === "serve" && mode === "runtime" && !isPreview;
  const connectSrc = mode === "published" ? `'self' ${publicDataOrigin(process.env.VITE_AGENTES_PUBLIC_DATA_URL)}` : "'self'";
  return {
    base: "/agentes/",
    plugins: [
      react(),
      contentSecurityPolicyMeta(buildContentSecurityPolicy(connectSrc)),
      ...(localRuntime ? [localProxyGuard()] : []),
    ],
    server: {
      host: "127.0.0.1",
      strictPort: true,
      headers: localSecurityHeaders,
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), contractsDir] },
      ...(localRuntime ? { proxy: localRuntimeProxy() } : {}),
    },
    preview: {
      host: "127.0.0.1",
      strictPort: true,
      headers: localSecurityHeaders,
    },
  };
});
