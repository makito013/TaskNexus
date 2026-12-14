import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FILES = ['automations/automationModel.js', 'automations/useRunAnnouncer.js', 'automations/AutomationRow.jsx', 'monitor/ActivityList.jsx', 'monitor/MobileMonitor.jsx', 'monitor/ScheduleBlock.jsx']

describe('relative times follow the server clock', () => {
  it.each(FILES)('%s does not read the device clock in seconds', (file) => {
    const source = readFileSync(path.resolve(HERE, '..', file), 'utf8')
    expect(source).not.toMatch(/Date\.now\(\)\s*\/\s*1000/)
  })
})
