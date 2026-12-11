# Módulo Automações — o que ainda não tem desenho

O Automações não tem desenho de identidade em `design/system/`. Nada foi inventado: a Fase 1 usa um interino declarado.

- **Pet:** não existe (silhueta, adereço, personalidade, frases, seis estados).
- **Cor do módulo:** não existe (`-tint`, `-ink`, `-on`, `-deep`, ponto).
- **Interino na Fase 1:**
  - item da trilha com ícone de traço (raio) e sem pet;
  - ilha falada pelo **Kan** (coordenador, despacho de agentes), que continua aparecendo também como colega "Abrir Projetos com Kan" (aceito, decisão A5 do refinamento);
  - módulo **neutro** (botão `action`, seleção `surface-2`); cor só como **estado** (rodando = `kan`, concluída = `navi`, avisos = `fin`, falhou = `danger`).
- **Decisão do dono:** criar o pet e a cor, ou assumir o Kan como pet do módulo. Quando definido, trocar o ícone da trilha (`modules.js`, `icon`), o `islandPet` e os acentos de estado.
- **Também sem desenho:** contagem e limite da cadeia (Fase 2). A Fase 1 deixa só um espaço vazio e sem texto na linha da execução.
- **Sem tela de Agentes na V3:** o aviso do codex manda configurar o agente codex na tela de Agentes da V2, por texto, sem link profundo.
