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

## Atualização (revisão cruzada de IA, mesma noite): o mapa fechado não bastava

A revisão independente achou confusáveis fora do mapa: armênio օ/ս, versaletes ᴅᴇᴘʟᴏɪ, IPA ɩ, cheroqui, lisu, copta, cirílico ҽ/ѡ e ɣ. Achou também preenchedores invisíveis: Hangul U+115F/U+1160/U+3164/U+FFA0 e braile vazio U+2800. Pior: num pedido misto ("corrija o bug e publɩque no site") a intenção de publicar sumia e saía um **plano** de correção.

Mudança complementar:
1. **Preenchedores invisíveis** (U+034F, U+115F, U+1160, U+17B4, U+17B5, U+2800, U+3164, U+FFA0) são removidos junto com os Cf. A palavra volta a ser reconhecida e recusada.
2. **Palavra suspeita → esclarecimento.** Uma palavra (depois da normalização) com letra latina não ASCII, ou que mistura ASCII com letra de outra escrita, faz a mensagem inteira pedir esclarecimento (`mixed-language`, com texto próprio sobre letras de outros alfabetos). Nunca sai plano. A recusa de publicação reconhecida continua antes. Não muda o contrato: o motivo já existe.

Evidências: orquestrador **309/309**, com 17 testes novos e a matriz de 234 linhas sem mudança de resultado. Mutações mortas: sem a regra de palavra suspeita, 16 falhas; sem remover preenchedores, 1 falha.

Limites aceitos:
- palavra cirílica ou grega com letras do mapa (russo, por exemplo) também pede esclarecimento;
- palavras com ß, æ, ø pedem esclarecimento;
- ~~uma palavra **inteira** escrita só com confusáveis de uma escrita fora do mapa e sem letra latina continua só "não reconhecida": não planeja, mas também não é recusada como publicação.~~ **Errado num pedido misto e corrigido em 2026-12-28** (abaixo).

## Atualização (auditoria de 2026-12-28): palavra inteira em outra escrita e símbolos que se leem como letras

O limite acima dizia que esse caso "não planeja". Num pedido misto, planejava. Reproduzido em `6aca531`: "corrija o bug do login e faça X", com X = "deploy" em lisu, cheroqui, braile, quadrados negativos ou indicadores regionais, ou a palavra equivalente em chinês e árabe, devolvia um **plano** sem avisar que X não foi lido.

Política única, no lugar da regra de mistura:
1. depois da normalização, **qualquer** letra ou número não ASCII pede esclarecimento;
2. símbolos que se leem como letras (circulados e quadrados negativos, bandeiras, braile, letras entre parênteses, ℮, ∂, APL) também;
3. a recusa de publicação reconhecida continua antes.

Efeito aceito: uma bandeira (🇧🇷), "Δ" ou uma palavra em chinês no pedido passa a pedir reescrita. Emojis comuns, setas, moedas, ordinais e expoentes não mudam.

Limite que continua: ofuscação só com ASCII ("depl0y", "d-e-p-l-o-y") não é detectada e tem teste que registra isso. O roteador não é fronteira de segurança (RV-A-I1): o plano nunca é executável e a publicação é negada pelo Permission Engine.

`RULES_VERSION` continua 5: a versão 5 ainda não foi enviada ao remoto.
