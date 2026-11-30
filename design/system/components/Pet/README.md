# Pet

O personagem de um módulo: corpo na cor do módulo, visor `pet-visor`, LED `pet-led` que faz a expressão e um adereço no topo. Cinco silhuetas (Bit, Tiq, Fin, Kan, Navi), seis estados.

## Uso
- Tamanhos: `pet-front` (60px) na ilha, `pet-side` (40px) para os colegas, `pet-nav` (34px) na trilha e na barra de abas, 96px na folha de referência.
- O consumidor passa o pet (`bit | tiq | fin | kan | navi`) e o estado (`idle | listening | talking | thinking | alert | sleeping`); o componente desenha o SVG inline com SMIL.
- Acessibilidade: `role="img"` com `aria-label="Fin em alerta"`. Decorativo (ao lado do nome): `aria-hidden="true"`.
- `prefers-reduced-motion`: sem bob, sem pulo, sem anel; só o LED troca de forma.
- Nunca redesenhe o LED com partes novas (sobrancelhas, boca extra): a expressão é só o LED e o corpo.
