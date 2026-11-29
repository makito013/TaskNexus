# Chip

Etiquetas pequenas de estado, contexto e filtro.

## Uso
- Estado: fundo `-tint` do módulo (ou `ok-tint`, `fin-tint`) com ponto na cor cheia e texto `-ink`. Rodando = `kan`, concluído = `navi`/`ok`, precisa de você = `fin`.
- Contexto neutro: borda `line`, texto `ink-muted` ("auto mode", "3 shells").
- Id de card: `mono-sm` em `surface-2`, `radius-sm`.
- Selos: `micro` 500 ("sua vez" em `fin-tint`; tipo de card: bug em `prio-high-tint`, história com borda).
- Filtro: 36px, `radius-pill`; o ativo inverte para `action`/`action-ink`.
- Chips não têm ação própria além de filtrar; estado nunca só por cor (sempre texto).
