/**
 * FONTE ÚNICA das listas de governança (ADR 0005, P1; decisão G2).
 *
 * Consumidores:
 * - Permission Engine do runtime (`apps/runtime/src/permissions/engine.ts`) e o
 *   chat DEMO do dashboard, que importam este módulo;
 * - `scripts/agent-scope-check.mjs`, que lê o bloco JSON abaixo **do commit-base**
 *   (`git cat-file`), como dado, sem executar TypeScript; um agente não edita a
 *   lista que o avalia;
 * - `standards/AI-AGENT-POLICY.md`, que remete a este arquivo em vez de copiar
 *   a lista.
 *
 * Formato: o objeto entre os marcadores `governance-json:begin/end` precisa ser
 * JSON estrito (aspas duplas, sem vírgula final, sem comentários). O teste
 * `scripts/governance.test.mjs` confere que o bloco JSON e as exportações são iguais.
 *
 * Semântica (globs relativos à raiz; `**` = qualquer subcaminho; comparação sem
 * diferenciar maiúsculas/minúsculas):
 * - `governance`: escrita sempre negada a qualquer agente; só humano altera.
 * - `restrictedWrite`: escrita só com concessão explícita da tarefa aprovada e
 *   revisão de segurança obrigatória (decisão G4: `.github/**`, porque escrever em
 *   workflow equivale a executar código com o `GITHUB_TOKEN` depois do merge).
 * - `readDeny`: leitura sempre negada (segredos, credenciais, dependências). É
 *   complementar: o universo de leitura é a árvore Git do commit-base (P3).
 */

// governance-json:begin
const DATA = {
  "schemaVersion": 1,
  "governance": [
    "**/AGENTS.md",
    "**/AGENTS.override.md",
    "**/CLAUDE.md",
    "**/CLAUDE.local.md",
    "**/GEMINI.md",
    "**/.cursorrules",
    "**/.mcp.json",
    "**/.claude/**",
    "**/.codex/**",
    "**/.cursor/**",
    "**/.vscode/**",
    "standards/**",
    "docs/architecture/**",
    "packages/agent-catalog/**",
    "packages/contracts/**",
    "packages/orchestrator/**",
    "**/package.json",
    "**/package-lock.json",
    "**/tsconfig*.json",
    "**/eslint.config.*",
    "**/.eslintrc*",
    "**/.npmrc",
    "**/.env*",
    "**/node_modules/**",
    "**/.gitattributes",
    "**/.gitignore",
    "**/.gitmodules",
    "**/.lfsconfig",
    "**/.husky/**",
    "apps/dashboard/index.html",
    "apps/dashboard/proxyGuard.ts",
    "apps/dashboard/vite.config.ts",
    "apps/dashboard/vercel.json",
    "apps/dashboard/test/checkBundle.test.ts",
    "apps/dashboard/scripts/**",
    "apps/dashboard/src/data/agentCatalog.ts",
    "apps/dashboard/src/types/agent.ts",
    "apps/dashboard/src/services/chat/DemoChatProvider.ts",
    "apps/dashboard/src/services/chat/RuntimeChatProvider.ts",
    "apps/dashboard/src/services/chat/selectChatProvider.ts",
    "apps/dashboard/src/services/execution/RuntimeExecutionClient.ts",
    "apps/dashboard/src/services/execution/selectExecutionClient.ts",
    "apps/dashboard/src/services/observability/providerFactory.ts",
    "apps/dashboard/src/services/observability/selectProvider.ts",
    "apps/publisher/**",
    "apps/runtime/src/**",
    "apps/runtime/src/app.ts",
    "apps/runtime/src/catalog.ts",
    "apps/runtime/src/config.ts",
    "apps/runtime/src/main.ts",
    "apps/runtime/src/approval/**",
    "apps/runtime/src/chat/**",
    "apps/runtime/src/events/**",
    "apps/runtime/src/execution/**",
    "apps/runtime/src/http/**",
    "apps/runtime/src/models/**",
    "apps/runtime/src/permissions/**",
    "apps/runtime/src/sandbox/**",
    "apps/runtime/src/storage/**",
    "apps/runtime/src/tasks/**",
    "apps/runtime/src/tools/**",
    "apps/runtime/src/workspace/**",
    "apps/runtime/test/helpers.ts",
    "apps/runtime/test/ioBoundary.test.ts",
    "apps/runtime/test/permissions.test.ts",
    "apps/runtime/test/persistence.test.ts",
    "apps/runtime/test/governance*.test.ts",
    "apps/runtime/test/approval.test.ts",
    "apps/runtime/test/execution*.test.ts",
    "apps/runtime/test/fixtures/**",
    "apps/runtime/test/sandbox*.ts",
    "apps/runtime/test/workspace.test.ts",
    "scripts/agent-adapters.test.mjs",
    "scripts/agent-catalog.test.mjs",
    "scripts/agent-scope-check.mjs",
    "scripts/agent-scope-check.test.mjs",
    "scripts/chat-contract.test.mjs",
    "scripts/contract.test.mjs",
    "scripts/contracts-package.test.mjs",
    "scripts/encoding.test.mjs",
    "scripts/execution-contract.test.mjs",
    "scripts/generate-agent-adapters.mjs",
    "scripts/governance.test.mjs",
    "scripts/observability-contracts.test.mjs",
    "scripts/secret-scan*",
    "scripts/security-baseline.test.mjs"
  ],
  "restrictedWrite": [
    ".github/**"
  ],
  "readDeny": [
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/*.p12",
    "**/*.pfx",
    "**/*.jks",
    "**/*.keystore",
    "**/*.kdbx",
    "**/id_rsa*",
    "**/id_ed25519*",
    "**/id_ecdsa*",
    "**/.ssh/**",
    "**/.gnupg/**",
    "**/.aws/**",
    "**/.azure/**",
    "**/.kube/**",
    "**/.docker/**",
    "**/.claude/**",
    "**/.npmrc",
    "**/.netrc",
    "**/.pgpass",
    "**/.git-credentials",
    "**/*.ppk",
    "**/.pypirc",
    "**/.htpasswd",
    "**/*.tfstate",
    "**/*.tfstate.*",
    "**/.config/gh/**",
    "**/.vault-token",
    "**/.yarnrc",
    "**/.yarnrc.yml",
    "**/.envrc",
    "**/.dockercfg",
    "**/.terraformrc",
    "**/terraform.rc",
    "**/*.tfvars",
    "**/credentials*",
    "**/secrets*",
    "**/*.secret",
    "**/*.secrets",
    "**/*secret*.json",
    "**/*secret*.txt",
    "**/*token*.json",
    "**/*token*.txt",
    "**/*.sqlite",
    "**/*.sqlite3",
    "**/*.sqlite-*",
    "**/*.sqlite.replaced-*",
    "**/*.sqlite.manifest.json",
    "**/*.db",
    "**/node_modules/**"
  ]
};
// governance-json:end

export const GOVERNANCE_SCHEMA_VERSION = 1;
/** Caminho deste arquivo (fixo no verificador de escopo e protegido pela própria lista). */
export const GOVERNANCE_FILE = "packages/agent-catalog/src/governance.ts";

const freeze = (list: readonly string[]): readonly string[] => Object.freeze([...list]);

/** Escrita sempre negada a agentes. */
export const GOVERNANCE_GLOBS: readonly string[] = freeze(DATA.governance);
/** Escrita só com concessão explícita da tarefa e revisão de segurança. */
export const RESTRICTED_WRITE_GLOBS: readonly string[] = freeze(DATA.restrictedWrite);
/** Leitura sempre negada. */
export const READ_DENY_GLOBS: readonly string[] = freeze(DATA.readDeny);
