/**
 * Tar do Sandbox Runner (ADR 0005, P4; ADR 0004, S8/S12; I05–I10 no nível do
 * formato). A saída do contêiner é não confiável: tipos especiais, caminhos
 * inseguros, duplicatas, cabeçalhos corrompidos e excessos são recusados.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { readTar, TarError, writeTar } from "../src/sandbox/tar.ts";
import type { TarFile } from "../src/sandbox/tar.ts";

const LIMITS = { maxEntries: 100, maxFileBytes: 1024, maxTotalBytes: 4096 };
const file = (path: string, text: string, executable = false): TarFile => ({ path, data: Buffer.from(text, "utf8"), executable });

/** Monta uma entrada tar arbitrária (para casos hostis que o gravador nunca produz). */
function rawEntry(name: string, type: string, data: Buffer = Buffer.alloc(0), options: { linkname?: string; mode?: number; corruptSum?: boolean; size?: number } = {}): Buffer {
  const header = Buffer.alloc(512);
  Buffer.from(name, "utf8").copy(header, 0, 0, 100);
  header.write(`${(options.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, "ascii");
  header.write("0001000\0", 108, "ascii");
  header.write("0001000\0", 116, "ascii");
  header.write(`${(options.size ?? data.length).toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write(type, 156, "ascii");
  if (options.linkname) header.write(options.linkname, 157, "utf8");
  header.write("ustar\u000000", 257, "ascii");
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  if (options.corruptSum) sum += 1;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, padding]);
}
const archive = (...entries: Buffer[]): Buffer => Buffer.concat([...entries, Buffer.alloc(1024)]);

test("ida e volta: arquivos, modo executável, UTF-8 e nome longo (GNU L) são preservados", () => {
  const long = `a/${"p".repeat(150)}/arquivo.txt`;
  const files = [file("README.md", "leia\n"), file("scripts/run.sh", "echo\n", true), file("docs/ação.md", "acentuação\n"), file(long, "longo\n")];
  const result = readTar(writeTar(files), LIMITS);
  assert.deepEqual(result.violations, []);
  assert.deepEqual([...result.files.keys()].sort(), files.map((item) => item.path).sort());
  for (const item of files) {
    const read = result.files.get(item.path);
    assert.ok(read);
    assert.equal(read.data.toString("utf8"), item.data.toString("utf8"));
    assert.equal(read.executable, item.executable, item.path);
  }
});

test("gravador recusa caminho inseguro (nunca exporta o que o Permission Engine não validou)", () => {
  for (const path of ["../x", "/etc/passwd", "a/../../b", ".git/config", "C:/x", "a\\b", "CON", "a:b"]) {
    assert.throws(() => writeTar([file(path, "x")]), TarError, path);
  }
});

test("I05–I08: link simbólico, hardlink, FIFO, dispositivo e diretório-link viram violação, nunca dado", () => {
  const result = readTar(
    archive(
      rawEntry("./", "5"),
      rawEntry("./a.txt", "0", Buffer.from("ok\n")),
      rawEntry("./lnk", "2", Buffer.alloc(0), { linkname: "/etc/passwd" }),
      rawEntry("./hard", "1", Buffer.alloc(0), { linkname: "./a.txt" }),
      rawEntry("./fifo", "6"),
      rawEntry("./char", "3"),
      rawEntry("./block", "4"),
      rawEntry("./d/root", "2", Buffer.alloc(0), { linkname: "/" }),
      rawEntry("./sparse", "S"),
    ),
    LIMITS,
  );
  assert.deepEqual([...result.files.keys()], ["a.txt"]);
  assert.deepEqual(
    result.violations.map((item) => `${item.path}:${item.reason}`),
    ["lnk:link", "hard:hardlink", "fifo:special-file", "char:special-file", "block:special-file", "d/root:link", "sparse:special-file"],
  );
});

test("I09: caminho inseguro, travessia, nome reservado e duplicata por caixa viram violação", () => {
  const result = readTar(
    archive(
      rawEntry("../fora.txt", "0", Buffer.from("x")),
      rawEntry("/abs.txt", "0", Buffer.from("x")),
      rawEntry("./.git/config", "0", Buffer.from("x")),
      rawEntry("./NUL.txt", "0", Buffer.from("x")),
      rawEntry("./x:ads", "0", Buffer.from("x")),
      rawEntry("./doc.md", "0", Buffer.from("1")),
      rawEntry("./DOC.md", "0", Buffer.from("2")),
    ),
    LIMITS,
  );
  assert.deepEqual([...result.files.keys()], ["doc.md"]);
  assert.deepEqual(result.violations.map((item) => item.reason), ["unsafe-path", "unsafe-path", "unsafe-path", "unsafe-path", "unsafe-path", "duplicate-entry"]);
});

test("PAX: só path e tempos; outra chave ou registro malformado falha fechado", () => {
  const pax = (body: string): Buffer => {
    let record = ` ${body}\n`;
    let length = record.length + 1;
    while (`${length}${record}`.length !== length) length += 1;
    return Buffer.from(`${length}${record}`, "utf8");
  };
  const ok = readTar(archive(rawEntry("./PaxHeader", "x", pax("path=docs/pax.md")), rawEntry("./ignorado", "0", Buffer.from("p"))), LIMITS);
  assert.deepEqual([...ok.files.keys()], ["docs/pax.md"]);
  assert.throws(() => readTar(archive(rawEntry("./PaxHeader", "x", pax("linkpath=/etc")), rawEntry("./a", "0")), LIMITS), TarError);
  assert.throws(() => readTar(archive(rawEntry("./PaxHeader", "x", Buffer.from("zz path=a\n")), rawEntry("./a", "0")), LIMITS), TarError);
  // Cabeçalho global (g) não é interpretado: vira entrada especial recusada.
  assert.deepEqual(readTar(archive(rawEntry("./PaxHeader", "g", pax("path=a"))), LIMITS).violations, [{ path: "PaxHeader", reason: "special-file" }]);
});

test("integridade: soma inválida, truncamento, número inválido e cabeçalho estendido órfão lançam erro", () => {
  const good = writeTar([file("a.txt", "conteúdo\n")]);
  assert.throws(() => readTar(archive(rawEntry("./a", "0", Buffer.from("x"), { corruptSum: true })), LIMITS), TarError);
  assert.throws(() => readTar(good.subarray(0, 700), LIMITS), TarError);
  assert.throws(() => readTar(good.subarray(0, 512), LIMITS), TarError);
  assert.throws(() => readTar(archive(rawEntry("./a", "0", Buffer.from("x"), { size: 4096 })).subarray(0, 1536), LIMITS), TarError);
  const badNumber = rawEntry("./a", "0", Buffer.from("x"));
  badNumber.write("9", 124, "ascii");
  assert.throws(() => readTar(archive(badNumber), LIMITS), TarError);
  assert.throws(() => readTar(archive(rawEntry("././@LongLink", "L", Buffer.from("x\0"))), LIMITS), TarError);
  assert.throws(() => readTar(Buffer.alloc(0), LIMITS), TarError);
});

test("limites: arquivo grande vira violação; total e quantidade excedidos lançam erro", () => {
  const big = readTar(writeTar([file("big.txt", "x".repeat(2000)), file("ok.txt", "y")]), LIMITS);
  assert.deepEqual(big.violations, [{ path: "big.txt", reason: "file-too-large" }]);
  assert.deepEqual([...big.files.keys()], ["ok.txt"]);
  const many = Array.from({ length: 5 }, (_, i) => file(`f${i}.txt`, "z".repeat(1000)));
  assert.throws(() => readTar(writeTar(many), LIMITS), TarError, "total");
  const count = Array.from({ length: 101 }, (_, i) => file(`n${i}.txt`, "z"));
  assert.throws(() => readTar(writeTar(count), LIMITS), TarError, "quantidade");
});

test("re-revisão 2026-12-17: qualquer byte depois do fim do tar invalida a leitura (tar forjado seguido do real)", () => {
  const limits = { maxEntries: 10, maxFileBytes: 1024, maxTotalBytes: 4096 };
  const forged = writeTar([{ path: "a.txt", data: Buffer.from("falso\n"), executable: false }]);
  const real = writeTar([{ path: "a.txt", data: Buffer.from("real\n"), executable: false }]);
  assert.throws(() => readTar(Buffer.concat([forged, real]), limits), /dados após o fim do tar/);
  assert.throws(() => readTar(Buffer.concat([real, Buffer.from([1])]), limits), /dados após o fim do tar/);
  // Preenchimento só com zeros continua aceito.
  assert.equal(readTar(Buffer.concat([real, Buffer.alloc(10240)]), limits).files.get("a.txt")?.data.toString(), "real\n");
});
