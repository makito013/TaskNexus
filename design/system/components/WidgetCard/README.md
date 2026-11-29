# Widget

O card de módulo do Início: assinado pelo pet, com o conteúdo mais urgente do módulo e um aviso quando há algo a fazer.

## Uso
- `surface`, borda `line`, `radius-xl`, padding `space-5`. Sem sombra.
- Cabeçalho: ponto de 10px na cor do módulo, título `body-sm` 600, "· Nome do pet" em `ink-muted`, e à direita um contador em `mono-sm` `ink-muted`.
- Itens de lista com 44px de altura mínima; prazo em `mono-sm` (`danger-ink` quando é hoje ou venceu).
- Aviso dentro do card: `fin-tint`/`fin-ink` com ponto `fin` e um botão `fin` que chama o pet pelo nome ("Perguntar ao Fin").
- O consumidor fornece módulo, título, itens e o aviso; o card não busca dados.
