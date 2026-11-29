# Card de aprovação

Um pedido de um agente para fazer algo com risco (push, reset de banco, pagamento). É o mesmo objeto no chat, na fila "Esperando você" e no balão do pet na ilha; resolver em um fecha nos três.

## Uso
- `fin-tint`, borda `fin-line`, raio 14px.
- Primeira linha: ponto `fin`, quem pede em `ink` 600, "quer", o comando em `mono-sm` `ink`, e o contexto (worktree, card) à direita em `fin-ink`.
- Texto do pedido em `body-sm` `ink`.
- Botões: Permitir (`action`), Negar (secundário), e um botão de texto `fin-ink` que abre o detalhe (diff, card).
- No celular o card inteiro é tocável e abre a folha de aprovação com Resumo, Diff e Cards; os botões sobem para `control-lg`.
- O consumidor fornece agente, comando, texto, contexto e as três ações; o card não executa nada.
