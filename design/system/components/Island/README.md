# Ilha

A casa da equipe, presa ao topo de toda tela. Mostra o pet do módulo aberto falando, os colegas pequenos, os botões de ação e o botão de voz.

## Uso
- Fundo `island`, borda `island-line`, `radius-island` só embaixo, `shadow-island`. É escura nos dois temas.
- Ordem fixa: pet da frente (`pet-front`) → nome (`eyebrow` na cor `-ink` do módulo) e frase (`body`) → ações (primária na cor do módulo) → divisória `island-divider` → colegas (`pet-side`, ponto `fin` se têm algo a dizer) → voz.
- Um repasse entre agentes vira um balão `island-surface` com o pet pequeno de quem recebeu e uma frase curta.
- Largura: o conteúdo; `max-width: 100%` e `flex-wrap` para telas estreitas. No celular use a variante pílula (`radius-island` nos quatro cantos, só o pet de plantão, frase e voz).
- O consumidor fornece a frase, as ações e o estado de cada pet; a ilha não decide nada.
