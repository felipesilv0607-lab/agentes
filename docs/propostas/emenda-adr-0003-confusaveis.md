# Emenda proposta à ADR 0003 (rev. 6), seção 7.3, item 1: confusáveis Unicode

**Estado:** código **implementado e testado** em `feat/block-5a`, a pedido explícito do responsável ("Corrigir caracteres Unicode confusáveis no Orchestrator", 2026-12-23). O **texto** da ADR aceita **não foi alterado**: ratificar esta emenda é decisão humana.

## Problema (revisão da PR #3, M1, Média)

A normalização da seção 7.3 (NFC → Cf → minúsculas → … → NFD sem marcas) não dobra letras de outras escritas que são visualmente idênticas às latinas. O pedido proibido de publicação escapava da recusa (`publish-forbidden`) e caía em esclarecimento ou num plano que omitia a intenção. Reproduzido em `c216307`, 5 de 6 variantes:

- `faça o dеploy do site` (е cirílico) e `publіque o site` (і cirílico) → `clarification/no-intent`;
- `ｄｅｐｌｏｙ` (largura total), `𝐝𝐞𝐩𝐥𝐨𝐲` (negrito matemático) e `DΕPLOY` (Ε grego) → idem.

Na 5A o efeito é limitado (o plano é só uma prévia, `executable: false`). Antes da S20 é pré-requisito.

## Mudança

1. **NFKC** no lugar de NFC: larguras, ligaduras e alfanuméricos matemáticos viram letras comuns.
2. Depois das minúsculas, um **mapa fechado de confusáveis** cirílicos e gregos troca cada letra pela latina parecida. É um subconjunto de UTS #39 restrito ao vocabulário: a, b, c, d, e, h, i, j, k, l, m, n, o, p, q, r, s, t, u, v, w, x, y, g.
3. `RULES_VERSION` 4 → **5**: a seção 7.1 exige "mesma entrada e mesma `rulesVersion` → mesmo resultado", e o resultado mudou para entradas com confusáveis.

O texto gravado e exibido não muda. A validação de payload da seção 5 (NFC, Cf, bidi) continua igual; só a normalização interna do roteador muda.

## Evidências

- `node --test packages/orchestrator/test/*.test.ts`: **292/292** (284 anteriores e 8 novos);
- todo termo do vocabulário é ponto fixo da normalização nova (teste);
- mutações mortas: sem o mapa, 5 falhas; NFC no lugar de NFKC, 2 falhas.

## Riscos e limites

- O mapa é fechado: outra escrita parecida que não esteja nele continua escapando. UTS #39 completo (skeleton) exigiria a tabela `confusables.txt` versionada; fica como alternativa.
- Texto legítimo em russo ou grego passa a gerar tokens latinos sem sentido. Efeito: esclarecimento, nunca plano novo; o vocabulário é português e inglês.
- **Alternativa (mais restritiva):** recusar token de escrita mista (latim + cirílico/grego) com `400 invalid-body` na validação. Muda o contrato HTTP e exige decisão.

## Decisão pedida

Ratificar a emenda (texto da seção 7.3, item 1, e da linha de `rulesVersion` na seção 7.2), escolher a alternativa restritiva ou rejeitar (reverter o commit).
