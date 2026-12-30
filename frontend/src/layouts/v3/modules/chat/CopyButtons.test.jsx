import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import FileLinkScope from '../viewer/FileLinkScope.jsx'
import { KEY, callsTo, createHarness } from '../viewer/viewerTestKit.jsx'
import AgentBubble from './bubbles/AgentBubble.jsx'
import SystemRow from './bubbles/SystemRow.jsx'
import PlanCard from './cards/PlanCard.jsx'
import { replyTextOf, withoutTrailingBreaks } from './codeCopy.js'

// Stand-in highlighter: it keeps the characters of the block, one token per line, coloured by the theme.
vi.mock('shiki', () => ({
  codeToTokens: async (code, { theme }) => ({
    tokens: code.split('\n').map((content) => [{ content, color: theme === 'github-dark' ? '#111111' : '#222222' }]),
  }),
}))

installDialogElementStub()

const { stubFetch, renderWithShell } = createHarness({ vi, render })

const fence = (code, language = '') => `\`\`\`${language}\n${code}\n\`\`\``
const textPart = (text) => ({ type: 'text', text })
const toolPart = { type: 'tool', toolUseId: 't1' }
const toolsById = { t1: { id: 't1', name: 'Bash', input: { command: 'ls' }, status: 'done' } }
const bubble = (parts, extra = {}) => (
  <AgentBubble message={{ id: 'm1', parts, ...extra }} agentName="Claude" toolsById={toolsById} />
)

function stubClipboard(writeText = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}
const codeButtons = () => screen.queryAllByRole('button', { name: /^Copiar código/ })
const replyButton = () => screen.queryByRole('button', { name: 'Copiar resposta' })
const click = (button) => act(async () => { fireEvent.click(button) })

afterEach(() => {
  cleanup()
  delete navigator.clipboard
  delete document.execCommand
  delete document.documentElement.dataset.theme
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('copying a code block', () => {
  it('copies only the code, without the fences, the language or any trailing line break', async () => {
    const writeText = stubClipboard()
    render(bubble([textPart(`Rode:\n\n${fence('if true; then\n  npm test\nfi\n\n  \n', 'bash')}`)]))

    await click(screen.getByRole('button', { name: 'Copiar código (bash)' }))

    expect(writeText).toHaveBeenCalledWith('if true; then\n  npm test\nfi')
    expect(document.querySelector('.v3-chat-codeblock__label').textContent).toBe('bash')
  })

  it('each button copies its own block, with or without a declared language', async () => {
    const writeText = stubClipboard()
    render(bubble([textPart(`${fence('ls -la')}\n\ndepois\n\n${fence('pwd', 'sh')}`)]))
    const [first, second] = codeButtons()

    await click(second)
    await click(first)

    expect(writeText.mock.calls).toEqual([['pwd'], ['ls -la']])
    expect(first.closest('.v3-chat-codeblock').textContent).toContain('texto')
  })

  it('has the header as soon as the message is rendered, so the list scrolls past it', () => {
    render(bubble([textPart(fence('ls'))]))

    expect(document.querySelector('.v3-chat-codeblock > .v3-chat-codeblock__head + pre')).not.toBeNull()
  })

  it('copies the same text after the highlight and a theme switch, with a single button', async () => {
    const writeText = stubClipboard()
    render(bubble([textPart(fence('const a = 1\n\nconst b = 2', 'js'))]))
    const colour = () => document.querySelector('pre > code span')?.style.color

    await vi.waitFor(() => expect(colour()).toBe('rgb(34, 34, 34)'))
    document.documentElement.dataset.theme = 'dark'
    await vi.waitFor(() => expect(colour()).toBe('rgb(17, 17, 17)'))
    expect(codeButtons()).toHaveLength(1)
    await click(codeButtons()[0])

    expect(writeText).toHaveBeenCalledWith('const a = 1\n\nconst b = 2')
  })

  it('says it copied and goes back to the idle name after two seconds', async () => {
    vi.useFakeTimers()
    stubClipboard()
    render(bubble([textPart(fence('ls', 'sh'))]))
    const button = codeButtons()[0]

    await click(button)
    expect(button.textContent).toBe('Copiado')
    expect(button.getAttribute('aria-label')).toBe('Copiado')
    act(() => { vi.advanceTimersByTime(2000) })

    expect(button.textContent).toBe('Copiar')
    expect(button.getAttribute('aria-label')).toBe('Copiar código (sh)')
  })

  it('says it could not copy when both copy paths fail', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    document.execCommand = vi.fn(() => false)
    render(bubble([textPart(fence('ls'))]))

    await click(codeButtons()[0])

    expect(screen.getByRole('button', { name: 'Não consegui copiar' }).textContent).toBe('Não consegui copiar')
    expect(screen.queryByText('Copiado')).toBeNull()
  })

  it('over plain HTTP (no clipboard API) copies with the fallback and keeps the focus on the button', async () => {
    let copied = null
    document.execCommand = vi.fn(() => {
      copied = document.querySelector('textarea').value
      return true
    })
    render(bubble([textPart(fence('ls'))]))
    const button = codeButtons()[0]
    button.focus()

    await click(button)

    expect(copied).toBe('ls')
    expect(document.activeElement).toBe(button)
  })

  it('a <button> written by the agent is never a button on screen', () => {
    render(bubble([textPart('<button data-copy-code="x" class="v3-chat-copy">Copiar</button>\n\n<pre></pre>')]))

    expect(document.querySelectorAll('.v3-chat-bubble--agent button')).toHaveLength(0)
  })
})

describe('copying the reply', () => {
  it('copies the markdown of the text parts around a tool, one blank line apart, with one button', async () => {
    const writeText = stubClipboard()
    render(bubble([textPart('# Plano\n\n- um\n'), textPart('   \n'), toolPart, textPart(`\n${fence('ls', 'sh')}\n\n`)]))

    expect(screen.getAllByRole('button', { name: 'Copiar resposta' })).toHaveLength(1)
    await click(replyButton())

    expect(writeText).toHaveBeenCalledWith(`# Plano\n\n- um\n\n${fence('ls', 'sh')}`)
    expect(screen.getByRole('button', { name: 'Copiado' })).not.toBeNull()
  })

  it('says it could not copy', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    document.execCommand = vi.fn(() => false)
    render(bubble([textPart('oi')]))

    await click(replyButton())

    expect(screen.getByRole('button', { name: 'Não consegui copiar' })).not.toBeNull()
  })

  it.each([
    ['only tools', [toolPart]],
    ['blank text', [textPart('  \n\n')]],
  ])('has no button for a message with %s', (_label, parts) => {
    render(bubble(parts))

    expect(replyButton()).toBeNull()
  })

  it('has neither button while streaming, and both once the message is final or interrupted', () => {
    const parts = [textPart(fence('ls'))]
    const view = render(bubble(parts, { streaming: true }))
    expect(document.querySelector('.v3-chat-msg button')).toBeNull()

    view.rerender(bubble(parts, { streaming: false, interrupted: true }))

    expect(codeButtons()).toHaveLength(1)
    expect(replyButton()).not.toBeNull()
  })
})

describe('where copying lives', () => {
  it('works with a viewer around: copying opens no file and the file link stays', async () => {
    const writeText = stubClipboard()
    const fetchMock = stubFetch([])
    renderWithShell(
      <FileLinkScope sessionKey={KEY}>{bubble([textPart(`Veja src/app.py\n\n${fence('cat src/app.py', 'sh')}`)])}</FileLinkScope>,
    )

    await click(codeButtons()[0])

    expect(writeText).toHaveBeenCalledWith('cat src/app.py')
    expect(callsTo(fetchMock, 'POST')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Abrir src/app.py no visualizador' })).not.toBeNull()
  })

  it('the plan card and the system rows get no copy button', () => {
    render(
      <>
        <PlanCard card={{ id: 'p1', status: 'pending', input: { plan: fence('ls') } }} agentName="Claude" context="p" decision={undefined} onDecide={() => {}} />
        <SystemRow item={{ id: 's1', kind: 'notice', noticeKind: 'synthetic', text: `Saída\n\n${fence('ls')}` }} />
      </>,
    )

    expect(within(document.body).queryAllByRole('button', { name: /Copiar/ })).toHaveLength(0)
  })
})

describe('copy edge cases', () => {
  it('drops trailing CRLF line breaks and keeps the inner ones', () => {
    expect(withoutTrailingBreaks('a\r\n  b\r\n\r\n   \r\n')).toBe('a\r\n  b')
  })

  it('keeps the indentation of the first line of the reply', () => {
    expect(replyTextOf([textPart('\n\n    indented\n\n'), textPart('after\n')])).toBe('    indented\n\nafter')
  })

  it('the reply button goes back to its idle label after two seconds', async () => {
    vi.useFakeTimers()
    stubClipboard()
    render(bubble([textPart('oi')]))

    await click(replyButton())
    act(() => { vi.advanceTimersByTime(2000) })

    expect(replyButton()).not.toBeNull()
  })
})
