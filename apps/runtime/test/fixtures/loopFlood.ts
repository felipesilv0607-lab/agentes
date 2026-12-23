/** Escreve uma linha muito maior que o limite do protocolo. */
process.stdout.write(`${"x".repeat(70 * 1024)}\n`);
setInterval(() => {}, 1000);
