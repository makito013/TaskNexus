import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import SystemRow from './bubbles/SystemRow.jsx'

afterEach(cleanup)

const CONTEXT_OUTPUT = [
  '## Context Usage',
  '',
  '**Model:** claude-fable-5-2',
  '',
  '### Estimated usage by category',
  '',
  '| Category | Tokens | Percentage |',
  '|----------|--------|------------|',
  '| System prompt | 5.8k | 0.6% |',
  '| Messages | 433.4k | 43.3% |',
].join('\n')

const notice = (text, noticeKind = 'local_command') => ({ id: 'n:1', kind: 'notice', noticeKind, text })

describe('SystemRow: output of a local command', () => {
  // /context reaches the thread as a <synthetic> assistant message (checked against a real chat).
  it.each(['synthetic', 'local_command'])('renders a multi-line %s output as markdown, with headings and a table', (kind) => {
    render(<SystemRow item={notice(CONTEXT_OUTPUT, kind)} />)

    const block = screen.getByRole('group', { name: 'Saída do comando' })
    expect(within(block).getByRole('heading', { name: 'Context Usage' })).toBeTruthy()
    const table = within(block).getByRole('table')
    expect(within(table).getByRole('cell', { name: 'Messages' })).toBeTruthy()
    expect(within(table).getByRole('cell', { name: '433.4k' })).toBeTruthy()
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('starts open and can be collapsed by its summary', () => {
    render(<SystemRow item={notice(CONTEXT_OUTPUT)} />)

    const details = screen.getByRole('group', { name: 'Saída do comando' })
    expect(details.open).toBe(true)
    fireEvent.click(within(details).getByText('Saída do comando'))
    expect(details.open).toBe(false)
  })

  it('keeps a one-line command output as a divider', () => {
    render(<SystemRow item={notice('Compacted')} />)

    expect(screen.getByRole('separator', { name: 'Compacted' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Saída do comando' })).toBeNull()
  })

  it('shows the HTML of a command output as text, never as markup', () => {
    render(<SystemRow item={notice('linha 1\n<img src=x onerror="alert(1)">')} />)

    const block = screen.getByRole('group', { name: 'Saída do comando' })
    expect(block.querySelector('img')).toBeNull()
    expect(block.textContent).toContain('<img src=x')
  })

  it('keeps a one-line synthetic notice as a divider', () => {
    render(<SystemRow item={notice('No response requested.', 'synthetic')} />)

    expect(screen.getByRole('separator', { name: 'No response requested.' })).toBeTruthy()
  })

  it('keeps a multi-line notice of another kind as a divider', () => {
    render(<SystemRow item={notice('a\nb', 'info')} />)

    expect(screen.getByRole('separator')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Saída do comando' })).toBeNull()
  })
})
