import { describe, it, expect } from 'vitest'
import {
  backgroundWorkText,
  chatStateOf,
  subagentsWorkingText,
  chatTitle,
  clockTime,
  elapsedLabel,
  islandFor,
  islandNoticeOf,
  MODE_COMPOSER_NOTE,
  MODE_HINT,
  MODE_MENU_FOOTER,
  MODE_STATUS,
  modeLabel,
  orderChats,
  PERMISSION_MODES,
  permissionReasonText,
  reasonForbidsSession,
  projectLabel,
  relativeTime,
  subagentDescription,
  subagentEndAnnouncement,
  subagentOriginText,
  turnMeta,
} from './chatLabels.js'

const NOW = 1_800_000_000_000 // ms
const ago = (seconds) => NOW / 1000 - seconds

describe('relativeTime', () => {
  it.each([
    [10, 'agora'],
    [59, 'agora'],
    [60, 'há 1 min'],
    [300, 'há 5 min'],
    [3599, 'há 59 min'],
    [3600, 'há 1 h'],
    [7200, 'há 2 h'],
    [86399, 'há 23 h'],
    [86400, 'ontem'],
    [2 * 86400, 'há 2 dias'],
    [6 * 86400, 'há 6 dias'],
  ])('%i s ago is "%s"', (seconds, text) => {
    expect(relativeTime(ago(seconds), NOW)).toBe(text)
  })

  it('older than a week is a short date, and a missing time is empty', () => {
    expect(relativeTime(ago(30 * 86400), NOW)).toMatch(/^\d{1,2} de [a-zç]{3}\.$/)
    expect(relativeTime(null, NOW)).toBe('')
    expect(relativeTime(undefined, NOW)).toBe('')
  })

  it('a time in the future is "agora", never negative', () => {
    expect(relativeTime(ago(-500), NOW)).toBe('agora')
  })
})

describe('small formatters', () => {
  it('clockTime is HH:mm and empty without a time', () => {
    expect(clockTime(new Date(2026, 10, 4, 9, 5).getTime() / 1000)).toBe('09:05')
    expect(clockTime(null)).toBe('')
  })

  it('turnMeta: seconds, minutes, cost only when reported, nothing for an error', () => {
    expect(turnMeta({ durationMs: 42000, costUsd: 0.03 })).toBe('Concluído em 42 s · US$ 0,03')
    expect(turnMeta({ durationMs: 65000 })).toBe('Concluído em 1 min 5 s')
    expect(turnMeta({ durationMs: 1000, costUsd: 0 })).toBe('Concluído em 1 s')
    expect(turnMeta({ durationMs: 1000, isError: true })).toBe('')
    expect(turnMeta(null)).toBe('')
  })

  it('elapsedLabel is m:ss', () => {
    expect(elapsedLabel(NOW - 42000, NOW)).toBe('0:42')
    expect(elapsedLabel(NOW - 125000, NOW)).toBe('2:05')
    expect(elapsedLabel(null, NOW)).toBe('0:00')
  })

  it('projectLabel is the last segment of the key', () => {
    expect(projectLabel('Pessoal/tn-sandbox')).toBe('tn-sandbox')
    expect(projectLabel('solo')).toBe('solo')
    expect(projectLabel('')).toBe('')
  })

  it('modeLabel: the default mode asks for approval; unknown falls back to it', () => {
    expect(modeLabel('default')).toBe('Pede aprovação')
    expect(modeLabel('acceptEdits')).toBe('Aceita edições')
    expect(modeLabel('plan')).toBe('Modo plano')
    expect(modeLabel('bypassPermissions')).toBe('Pede aprovação')
  })

  it('PERMISSION_MODES offers the four modes the server allows and never a mode of the CLI that releases everything', () => {
    expect(PERMISSION_MODES.map((item) => item.value)).toEqual(['default', 'acceptEdits', 'plan', 'fullAccess'])
    expect(PERMISSION_MODES.map((item) => item.label)).toEqual(['Pede aprovação', 'Aceita edições', 'Modo plano', 'Liberar tudo'])
    expect(PERMISSION_MODES.every((item) => item.support.length > 0)).toBe(true)
    expect(PERMISSION_MODES.some((item) => /bypass|dontAsk/i.test(item.value))).toBe(false)
  })

  it('"Liberar tudo" says plainly what runs with no request, .claude and .git included, and that choosing a browser still asks', () => {
    const fullAccess = PERMISSION_MODES.find((item) => item.value === 'fullAccess')
    expect(modeLabel('fullAccess')).toBe('Liberar tudo')
    expect(fullAccess.support).toBe('Roda comandos, edições e ferramentas sem pedir — inclusive em .claude e .git.')
    expect(MODE_HINT.fullAccess).toMatch(/rodam direto, inclusive em \.claude e \.git/)
    const texts = [MODE_HINT.fullAccess, MODE_COMPOSER_NOTE.fullAccess, MODE_MENU_FOOTER.find((line) => line.startsWith('Em Liberar tudo'))]
    for (const text of texts) {
      expect(text).not.toMatch(/nada pede/i)
      expect(text).toMatch(/Com mais de um navegador, a escolha ainda pede/)
    }
    expect(MODE_STATUS.confirmed('fullAccess')).toBe('Modo: Liberar tudo.')
  })

  it('the composer note exists only for the modes that are not the default, and says what still asks', () => {
    expect(MODE_COMPOSER_NOTE.default).toBeUndefined()
    expect(MODE_COMPOSER_NOTE.acceptEdits).toContain('comandos de shell continuam pedindo')
    expect(MODE_COMPOSER_NOTE.plan).toContain('Modo plano ligado')
    expect(MODE_COMPOSER_NOTE.fullAccess).toBe('Liberar tudo ligado. Comandos, edições e ferramentas rodam direto, inclusive em .claude e .git. Com mais de um navegador, a escolha ainda pede aprovação.')
  })

  it('no text promises that something asks "em qualquer modo" now that "Liberar tudo" exists', () => {
    const texts = [...MODE_MENU_FOOTER, permissionReasonText('protected_path'), permissionReasonText('protected_tool')]
    expect(texts.some((text) => /qualquer modo/.test(text))).toBe(false)
    expect(permissionReasonText('protected_path')).toMatch(/menos Liberar tudo/)
    expect(permissionReasonText('protected_tool')).toMatch(/menos Liberar tudo/)
  })

  it('MODE_STATUS names the mode that was confirmed', () => {
    expect(MODE_STATUS.confirmed('acceptEdits')).toBe('Modo: Aceita edições.')
    expect(MODE_STATUS.busy).toBe('Trocando o modo de permissão…')
  })

  it('permissionReasonText speaks only for the gates of the product, and a protected path or a shell is never remembered', () => {
    expect(permissionReasonText('protected_path')).toMatch(/configuração da pasta ou do agente/)
    expect(permissionReasonText('shell_in_accept_edits')).toMatch(/shell/)
    expect(permissionReasonText('outside_folders')).toMatch(/fora das pastas/)
    expect(permissionReasonText('protected_tool')).toMatch(/\.claude ou no \.git/)
    expect(permissionReasonText('protected_tool')).not.toMatch(/shell/)
    expect(permissionReasonText(null)).toBeNull()
    expect(permissionReasonText('whatever')).toBeNull()
    expect(reasonForbidsSession('protected_path')).toBe(true)
    expect(reasonForbidsSession('shell_in_accept_edits')).toBe(true)
    expect(reasonForbidsSession('protected_tool')).toBe(true)
    expect(reasonForbidsSession('outside_folders')).toBe(false)
    expect(reasonForbidsSession(null)).toBe(false)
  })
})

describe('chatTitle', () => {
  it('prefers the name, then the first message clipped to one line, then "Nova conversa"', () => {
    expect(chatTitle({ display_name: '  Meu chat ' }, 'ignorada')).toBe('Meu chat')
    expect(chatTitle({ display_name: null }, 'linha 1\n\nlinha   2')).toBe('linha 1 linha 2')
    expect(chatTitle({}, 'x'.repeat(100))).toHaveLength(60)
    expect(chatTitle({}, 'x'.repeat(100)).endsWith('…')).toBe(true)
    expect(chatTitle(null, '')).toBe('Nova conversa')
    expect(chatTitle({ display_name: '   ' }, '   ')).toBe('Nova conversa')
  })
})

describe('chatStateOf priorities', () => {
  it('pending approvals beat running, and "needs attention" alone reads "Turno concluído"', () => {
    expect(chatStateOf({ live_status: 'running', pending_permissions: 1 }).state).toBe('needs_you')
    expect(chatStateOf({ live_status: 'awaiting_permission' }).detail).toBe('Turno concluído')
    expect(chatStateOf({ live_status: 'idle', needs_attention: true }).state).toBe('needs_you')
  })

  it('the open conversation can mark the attention as seen', () => {
    expect(chatStateOf({ live_status: 'idle', needs_attention: true }, { attentionSeen: true }).state).toBe('stopped')
  })

  it('failed beats nothing live; a failed row with a live process is not "failed"', () => {
    expect(chatStateOf({ status: 'failed', live_status: null, last_error: { reason: 'folder_unavailable' } })).toMatchObject({
      state: 'failed',
      detail: 'pasta não encontrada',
    })
    expect(chatStateOf({ status: 'failed', live_status: 'idle' }).state).toBe('stopped')
  })

  it('an unknown failure reason gets a neutral detail', () => {
    expect(chatStateOf({ status: 'failed', last_error: { reason: 'weird' } }).detail).toBe('Tente de novo.')
  })

  it('no live process is resumable, with the last activity', () => {
    const info = chatStateOf({ status: 'stopped', updated_at: ago(7200) }, { now: NOW })
    expect(info).toMatchObject({ state: 'resumable', label: 'Retomável', detail: 'Última atividade há 2 h' })
  })
})

describe('orderChats', () => {
  it('sorts by the fixed state order, then by recency', () => {
    const rows = [
      { session_key: 'f', status: 'failed', updated_at: 5 },
      { session_key: 'r2', status: 'stopped', updated_at: 1 },
      { session_key: 'r1', status: 'stopped', updated_at: 9 },
      { session_key: 'n', live_status: 'awaiting_permission', pending_permissions: 1, updated_at: 0 },
      { session_key: 'run', live_status: 'running', updated_at: 3 },
      { session_key: 'idle', live_status: 'idle', updated_at: 2 },
    ]
    expect(orderChats(rows).map(({ session }) => session.session_key)).toEqual(['n', 'run', 'idle', 'r1', 'r2', 'f'])
  })
})

describe('islandNoticeOf', () => {
  const live = { pendingCount: 0, running: false, turnKey: 42, replayComplete: true }

  it.each([
    ['not found', { notFound: true, running: true, replayComplete: false }, { announce: true, failed: true }],
    ['failed', { failed: true, pendingCount: 1, replayComplete: false }, { announce: true, failed: true }],
    ['waiting, even with the turn running', { pendingCount: 1, running: true }, { announce: true, waiting: true }],
    ['working', { running: true, subagentsWorking: 1 }, { bubble: 'brief', announce: true, turnKey: 42, waiting: false }],
    ['sub-agents left running', { subagentsWorking: 1 }, { announce: true, waiting: false }],
    ['shells left running', { shellsWorking: 1 }, { announce: true, waiting: false }],
    ['at rest', {}, { waiting: false }],
  ])('%s', (_label, situation, expected) => {
    expect(islandNoticeOf({ ...live, ...situation })).toEqual(expected)
  })

  it.each([
    ['waiting', { pendingCount: 1 }],
    ['working', { running: true }],
    ['background work', { subagentsWorking: 1 }],
  ])('%s is silent while the log is replayed', (_label, situation) => {
    expect(islandNoticeOf({ ...live, ...situation, replayComplete: false })).toEqual({})
  })
})

describe('islandFor', () => {
  it('speaks as the Designer wrote, by priority', () => {
    expect(islandFor({ agentName: 'Claude', pendingCount: 1, running: true })).toEqual({ message: 'Claude está esperando você.', state: 'alert' })
    expect(islandFor({ agentName: 'Claude', pendingCount: 0, running: true })).toEqual({ message: 'Claude está trabalhando. Aviso quando terminar.', state: 'thinking' })
    expect(islandFor({ agentName: 'Claude', pendingCount: 0, running: false })).toEqual({ message: 'Chat aberto com Claude.', state: 'idle' })
    expect(islandFor({ agentName: 'Claude', failed: true, pendingCount: 2 })).toEqual({ message: 'Esse chat não abriu. Veja o aviso.', state: 'alert' })
    expect(islandFor({ notFound: true, failed: true })).toEqual({ message: 'Essa conversa não foi encontrada.', state: 'alert' })
  })
})

describe('sub-agent description chosen by the model', () => {
  const entry = { description: 'Leitura‮gnp.txt​ segura', status: 'completed' }
  // eslint-disable-next-line no-control-regex
  const RAW = /[​-‏‪-‮]/

  it('never lets a bidi or zero-width character through raw, in the chip, the aria-label text, the title and the announcement', () => {
    for (const text of [subagentDescription(entry), subagentOriginText(entry), subagentEndAnnouncement(entry)]) {
      expect(RAW.test(text)).toBe(false)
      expect(text).toContain('⟦U+202E⟧')
      expect(text).toContain('⟦U+200B⟧')
    }
  })

  it('cuts the chip before marking, so a marker is never split', () => {
    const long = { description: `${'a'.repeat(25)}‮bbbbb` }
    expect(subagentOriginText(long)).toBe(`Subagente: ${'a'.repeat(25)}⟦U+202E⟧b…`)
  })
})

describe('sub-agents working (card 334)', () => {
  it('says how many sub-agents work, in the singular and the plural', () => {
    expect(subagentsWorkingText(1)).toBe('1 subagente trabalhando…')
    expect(subagentsWorkingText(3)).toBe('3 subagentes trabalhando…')
  })

  it('keeps a row running while only its sub-agents work, and says so', () => {
    const idle = { live_status: 'idle', needs_attention: false }
    expect(chatStateOf(idle, { running: true, subagentsWorking: 2, attentionSeen: true })).toMatchObject({ state: 'running', detail: '2 subagentes trabalhando…' })
    expect(chatStateOf(idle, { running: true, tool: 'Bash', subagentsWorking: 0 }).detail).toBe('Usando Bash')
    expect(chatStateOf(idle, { running: true }).detail).toBe('Respondendo…')
  })

  it('the island says the sub-agents work, without promising a notice at their end', () => {
    expect(islandFor({ agentName: 'Claude', pendingCount: 0, running: false, subagentsWorking: 2 }))
      .toEqual({ message: 'Claude tem 2 subagentes trabalhando…', state: 'thinking' })
    expect(islandFor({ agentName: 'Claude', pendingCount: 0, running: true, subagentsWorking: 2 }).message)
      .toBe('Claude está trabalhando. Aviso quando terminar.')
  })
})

describe('shells running in the background (card 339)', () => {
  it('says what works in the background: sub-agents, shells or both', () => {
    expect(backgroundWorkText(1, 0)).toBe('1 subagente trabalhando…')
    expect(backgroundWorkText(0, 1)).toBe('1 shell rodando…')
    expect(backgroundWorkText(0, 2)).toBe('2 shells rodando…')
    expect(backgroundWorkText(1, 1)).toBe('1 subagente e 1 shell rodando…')
    expect(backgroundWorkText(2, 3)).toBe('2 subagentes e 3 shells rodando…')
  })

  it('keeps a row "Rodando" while only a shell runs, and says so', () => {
    expect(chatStateOf({ live_status: 'idle' }, { running: true, shellsWorking: 1, attentionSeen: true }))
      .toMatchObject({ state: 'running', label: 'Rodando', detail: '1 shell rodando…' })
    expect(chatStateOf({ live_status: 'idle' }, { running: true, subagentsWorking: 1, shellsWorking: 1, attentionSeen: true }).detail)
      .toBe('1 subagente e 1 shell rodando…')
  })

  it('the island says a shell is still running', () => {
    expect(islandFor({ agentName: 'Claude', pendingCount: 0, running: false, shellsWorking: 1 }))
      .toEqual({ message: 'Claude tem 1 shell rodando…', state: 'thinking' })
  })
})
