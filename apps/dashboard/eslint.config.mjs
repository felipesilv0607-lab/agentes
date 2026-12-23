// Lint do repositório (2026-12-23). Complementa o `tsc` estrito, sem repetir o que ele
// já cobre (tipos, variáveis não usadas): foca em regras que o compilador não vê.
//   - React: regras dos hooks (ordem de chamada e dependências).
//   - TypeScript com tipos: promessas não aguardadas ou usadas onde se espera valor
//     síncrono (relevante no runtime assíncrono e no caminho do chat sem `await`).
// Executar a partir da raiz do repositório:  npm --prefix apps/dashboard run lint
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/out/**", "**/*.d.ts"],
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      // `test()`/`describe()` do node:test devolvem promessa por desenho (o executor as acompanha).
      "@typescript-eslint/no-floating-promises": ["error", { allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] }] }],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-implied-eval": "error",
      "no-eval": "error",
      "no-new-func": "error",
      "no-debugger": "error",
      // `x != null` (nulo ou indefinido) é idiomático e intencional; o resto exige ===.
      "eqeqeq": ["error", "always", { null: "ignore" }],
    },
  },
  {
    // Testes do dashboard compilam com o tsconfig de testes (tipos do Node).
    files: ["**/dashboard/test/**/*.ts", "**/dashboard/proxyGuard.ts", "**/dashboard/vite.config.ts"],
    languageOptions: { parserOptions: { projectService: false, project: "./tsconfig.test.json", tsconfigRootDir: import.meta.dirname } },
  },
  {
    // Testes do orquestrador compilam com o tsconfig do runtime (que os inclui).
    files: ["**/orchestrator/test/**/*.ts"],
    languageOptions: { parserOptions: { projectService: false, project: "../runtime/tsconfig.json", tsconfigRootDir: import.meta.dirname } },
  },
  {
    files: ["**/dashboard/src/**/*.tsx", "**/dashboard/src/**/*.ts"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
);
