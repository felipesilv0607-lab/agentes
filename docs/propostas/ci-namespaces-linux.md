# Proposta: testes de encerramento do verificador no CI

Data: 2026-12-28. Estado: **PROPOSTO**. Nada em `.github/**` foi alterado.

## O problema

No Linux, o `run` do verificador usa um namespace de PID sem privilégio. O Ubuntu 24.04 restringe esse recurso por padrão ([explicação do Ubuntu](https://discourse.ubuntu.com/t/understanding-apparmor-user-namespace-restriction/58007)), e o job `scope-checker-tests` usa `ubuntu-latest`.

Quando o recurso é negado, o `run` recusa com saída 2, que é seguro. Mas os dois testes que provam o encerramento são **pulados, e o job fica verde**.

| Ambiente | Resultado |
|---|---|
| Contêiner com namespaces permitidos | 73 de 73, nenhum pulado |
| Contêiner com namespaces negados | Dos 4 testes de encerramento, 2 passam e 2 são pulados |
| Runner do GitHub | **Confirmado em 2026-12-29**: 71 passam e 2 são pulados, nas três execuções (`52536508269`, `52536663930`, `52536596844`) |

## Opções

1. **Ver primeiro o log do CI** depois do próximo push autorizado. Se nada for pulado, nenhuma mudança é necessária.
2. **Liberar no job, se for pulado** (recomendada nesse caso). Um passo antes dos testes, que vale só para o runner descartável:
   ```yaml
   - name: Allow unprivileged user namespaces
     run: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
   ```
3. **Perfil do AppArmor só para o `unshare`.** Mais restrito, porém mais complexo de manter.

As opções 2 e 3 alteram `.github/**` e dependem de você.

**Aceitação:** log do job com 73 testes e nenhum pulado.
