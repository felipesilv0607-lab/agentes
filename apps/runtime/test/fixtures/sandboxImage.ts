/**
 * FONTE ÚNICA da imagem dos testes com Docker real (sandbox e laço em contêiner) e do job
 * de CI proposto (docs/propostas/ci-sandbox-docker.md extrai daqui). Fixada por digest;
 * nenhuma tag mutável; o runtime nunca faz pull (`--pull never`).
 */
export const SANDBOX_TEST_IMAGE = "node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f";
