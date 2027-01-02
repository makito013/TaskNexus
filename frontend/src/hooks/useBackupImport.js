import { useEffect, useRef, useState } from 'react'
import { backupApi } from '../services/backupApi.js'
import { systemApi } from '../services/systemApi.js'
import { MAX_UPLOAD_BYTES } from '../utils/backupText.js'

const TOO_LARGE = 'O arquivo passa de 2 GB. Importe pela linha de comando do servidor: python -m app.backup import.'
const CHECK_AGAIN = 'A conferência deste backup não vale mais. Envie o arquivo de novo.'
const NOT_PENDING = 'Esta importação não está mais pendente: o servidor já reiniciou ou ela foi descartada.'

const rowOf = (group) => ({ from: group.prefix, to: '', error: '', group })

// The refused folders go to their own fields. One the person never saw (a folder of the backup this app does not
// accept) becomes a new field, because it has to go somewhere else.
function withProblems(rows, problems) {
  const byFolder = new Map(problems.map((problem) => [problem.from_prefix, problem.message]))
  const known = rows.map((row) => ({ ...row, error: byFolder.get(row.from) ?? '' }))
  const seen = new Set(rows.map((row) => row.from))
  const added = [...byFolder].filter(([from]) => !seen.has(from))
  return [...known, ...added.map(([from, error]) => ({ from, to: '', error, group: null }))]
}

const quietly = (promise) => promise.catch(() => {})

// Whether this server takes an import: null while it is not known. Without an answer the server is the one to refuse.
export function useCanImport() {
  const [canImport, setCanImport] = useState(null)
  useEffect(() => {
    let mounted = true
    systemApi.getSystemInfo().then((info) => info?.admin?.import_backup !== false, () => true)
      .then((allowed) => { if (mounted) setCanImport(allowed) })
    return () => { mounted = false }
  }, [])
  return canImport
}

// An import from the file to the restart. `phase`: form | review | confirmed.
export function useBackupImport() {
  const [phase, setPhase] = useState('form')
  const [busy, setBusy] = useState(null) // null | 'check' | 'confirm' | 'discard'
  const [file, setFile] = useState(null)
  const [password, setPassword] = useState('')
  const [review, setReview] = useState(null)
  const [rows, setRows] = useState([])
  const [replaces, setReplaces] = useState(false)
  const [confirmed, setConfirmed] = useState(null)
  const [message, setMessage] = useState({ result: '', error: '' })
  const busyRef = useRef(null)
  const mountedRef = useRef(true)
  // What was checked and not confirmed holds readable tokens on the server, so it never outlives the screen. Discarding
  // also undoes a confirmed import: the id leaves this ref the moment the confirmation is asked.
  const unconfirmedRef = useRef(null)
  const startedRef = useRef(false)

  // An import confirmed earlier, on this screen or on another one, still waits for the restart: it is what to show.
  const showPending = async ({ unless = () => false } = {}) => {
    const { pending } = await backupApi.fetchImportState().catch(() => ({ pending: null }))
    if (!pending || !mountedRef.current || unless()) return false
    unconfirmedRef.current = null
    setReview(pending)
    setRows([])
    setConfirmed(pending)
    setPhase('confirmed')
    return true
  }

  useEffect(() => {
    mountedRef.current = true
    showPending({ unless: () => startedRef.current })
    return () => {
      mountedRef.current = false
      if (unconfirmedRef.current) quietly(backupApi.discardImport(unconfirmedRef.current))
      unconfirmedRef.current = null
    }
  }, [])

  // One request at a time; the ref is what blocks a second click in the same tick.
  const run = async (operation, action) => {
    if (busyRef.current) return
    busyRef.current = operation
    setBusy(operation)
    setMessage({ result: '', error: '' })
    try {
      await action()
    } finally {
      busyRef.current = null
      if (mountedRef.current) setBusy(null)
    }
  }

  const backToForm = (next = {}) => {
    unconfirmedRef.current = null
    setReview(null)
    setRows([])
    setConfirmed(null)
    setPhase('form')
    setMessage({ result: '', error: '', ...next })
  }

  const check = () => run('check', async () => {
    startedRef.current = true
    // The server refuses by the announced size, without reading: to the browser that can look like a lost connection.
    if (file.size > MAX_UPLOAD_BYTES) {
      setMessage({ result: '', error: TOO_LARGE })
      return
    }
    try {
      const staged = await backupApi.stageImport(file, password)
      if (!mountedRef.current) {
        quietly(backupApi.discardImport(staged.staging_id))
        return
      }
      unconfirmedRef.current = staged.staging_id
      setReview(staged)
      setRows(staged.path_groups.map(rowOf))
      setReplaces(staged.will_replace_existing)
      setPassword('')
      setPhase('review')
    } catch (error) {
      if (mountedRef.current) setMessage({ result: '', error: error.message })
    }
  })

  // Resolves to true when the server asks for the replacement to be confirmed first.
  const confirm = async ({ confirmReplace }) => {
    let mustAsk = false
    await run('confirm', async () => {
      const id = review.staging_id
      unconfirmedRef.current = null
      const mappings = rows.filter((row) => row.to.trim()).map((row) => ({ from_prefix: row.from, to_prefix: row.to.trim() }))
      try {
        const answer = await backupApi.confirmImport(id, mappings, confirmReplace)
        if (!mountedRef.current) return
        setConfirmed(answer)
        setPhase('confirmed')
      } catch (error) {
        if (!mountedRef.current) {
          // A refusal leaves it unconfirmed; with no answer it may have been confirmed, and that stays.
          if (error.status && error.code !== 'import_already_confirmed') quietly(backupApi.discardImport(id))
          return
        }
        // The answer of an earlier try was lost on the way.
        if (error.code === 'import_already_confirmed') {
          setConfirmed({})
          setPhase('confirmed')
          return
        }
        if (error.code === 'staging_not_found') {
          backToForm({ error: CHECK_AGAIN })
          return
        }
        if (error.status) unconfirmedRef.current = id
        if (error.code === 'confirm_replace_required') {
          setReplaces(true)
          mustAsk = true
          return
        }
        if (error.code === 'invalid_mapping') setRows((current) => withProblems(current, error.mappings))
        setMessage({ result: '', error: error.message })
      }
    })
    return mustAsk
  }

  // From the review it gives up; from a confirmed import it takes it back.
  const discard = () => run('discard', async () => {
    const wasConfirmed = phase === 'confirmed'
    try {
      await backupApi.discardImport(review.staging_id)
    } catch (error) {
      if (!mountedRef.current) return
      if (error.code !== 'staging_not_found') {
        setMessage({ result: '', error: error.message })
        return
      }
      backToForm(wasConfirmed ? { error: NOT_PENDING } : {})
      return
    }
    // Another import may be waiting: then "nothing was changed" would not be true for long.
    if (await showPending()) return
    if (mountedRef.current) backToForm({ result: wasConfirmed ? 'Importação desfeita. Nada foi alterado.' : 'Importação cancelada. Nada foi alterado.' })
  })

  const changeRow = (from, to) => {
    setRows((current) => current.map((row) => (row.from === from ? { ...row, to, error: '' } : row)))
  }

  return {
    phase, busy, file, setFile, password, setPassword, review, rows, changeRow, replaces, confirmed, message,
    check, confirm, discard,
  }
}
