import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { ONE_SHOT_NOTICE } from './editorModel.js'

// The notice of the card "Agente executor" for the kinds that run in a terminal. Text only: the V3 has no screen of
// Agentes, so there is no link to configure the codex (the instruction says where).
export default function CapabilityNotice({ kind, agent }) {
  if (kind === 'codex') {
    return (
      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <div>
          <p>
            O codex precisa que a pasta de cada execução já seja de confiança nele. Com a pasta do card, cada pasta nova
            precisa ser aberto no codex uma vez. O fim da execução é aproximado: ele termina quando avisa que acabou, fica
            parado por muito tempo ou o processo sai. Não dá para escolher ferramentas.
          </p>
          <p>
            Configure o agente codex na tela de Agentes: o comando precisa ser o caminho completo do node.exe seguido do
            caminho do codex.js.
          </p>
          <p>
            No codex, as ferramentas de card do Escritório não funcionam dentro da automação. Para mover o card, use os
            movimentos de “Ao iniciar” e “Ao finalizar”.
          </p>
        </div>
      </div>
    )
  }
  if (kind === 'terminal') {
    return (
      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <p>
          O comando roda cru, como se você o digitasse. Se ele chamar um programa que espera uma resposta (por exemplo,
          pause), fica parado até o tempo máximo. Read-Host falha na hora. Nada do TaskNexus o limita.
        </p>
      </div>
    )
  }
  // Lot 3.5 F5 (Designer F5.2): the Antigravity runs one task per process. Each run leaves a conversation in its own
  // history (`~/.gemini`), outside the TaskNexus. It has no card tools of the Escritório either.
  if (kind === 'gemini') {
    return (
      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <div>
          <p>{ONE_SHOT_NOTICE}</p>
          <p>
            Cada execução deixa uma conversa no histórico do próprio Antigravity. Para mover o card, use os movimentos de
            “Ao iniciar” e “Ao finalizar”.
          </p>
        </div>
      </div>
    )
  }
  if (agent && !agent.available) {
    return (
      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <p>O agente {agent.name} não está disponível agora. Escolha outro para salvar.</p>
      </div>
    )
  }
  return null
}
