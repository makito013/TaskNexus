import { useCallback, useEffect, useRef, useState } from 'react'
import { backupApi } from '../services/backupApi.js'

const POLL_MS = 1000
// Of polls in a row without an answer: a phone that slept for a moment must not lose its backup.
const MAX_MISSED_POLLS = 15
// The server builds one backup at a time and only its id leads to the file: leaving the screen must not lose it.
const STORAGE_KEY = 'tasknexus-backup-export'

const IDLE = { status: 'idle', id: null, progress: 0, sizeBytes: 0, missingFiles: 0, error: '' }
const FAILED = 'Não foi possível gerar o backup. Tente de novo.'

function readStoredId() {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function storeId(id) {
  try {
    if (id) window.sessionStorage.setItem(STORAGE_KEY, id)
    else window.sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* without storage the backup is only lost when the screen is left */
  }
}

// The navigation of the browser itself: it streams to the disk and shows its own progress.
function openDownload(url) {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}

// A backup from the password to the file. `state.status`: idle | starting | building | ready | downloaded. An `error`
// comes with `idle`, except a download that could not be checked, which stays `ready`.
export function useBackupExport() {
  const [state, setState] = useState(IDLE)
  const busyRef = useRef(false)
  // Only the last loop started may write the state; leaving the screen retires them all.
  const turnRef = useRef(0)

  const end = useCallback((error = '') => {
    storeId(null)
    setState({ ...IDLE, error })
  }, [])

  const follow = useCallback(async (id, { resumed = false } = {}) => {
    turnRef.current += 1
    const turn = turnRef.current
    let missed = 0
    while (turnRef.current === turn) {
      let answer = null
      let failure = null
      try {
        answer = await backupApi.fetchExport(id)
      } catch (error) {
        failure = error
      }
      if (turnRef.current !== turn) return
      if (failure) {
        missed += 1
        // One that was left behind and is gone is no news to anyone.
        if (failure.code === 'export_not_found') return end(resumed ? '' : failure.message)
        if (missed >= MAX_MISSED_POLLS) return end(failure.message)
      } else {
        missed = 0
        if (answer.status === 'failed') return end(answer.error?.message ?? FAILED)
        const ready = answer.status === 'ready'
        setState({
          ...IDLE, status: ready ? 'ready' : 'building', id, progress: answer.progress,
          sizeBytes: answer.size_bytes ?? 0, missingFiles: answer.missing_files ?? 0,
        })
        if (ready) return undefined
      }
      await new Promise((resolve) => { setTimeout(resolve, POLL_MS) })
    }
    return undefined
  }, [end])

  useEffect(() => {
    const stored = readStoredId()
    if (stored) follow(stored, { resumed: true })
    return () => { turnRef.current += 1 }
  }, [follow])

  const start = async (password) => {
    if (busyRef.current) return
    busyRef.current = true
    const turn = turnRef.current
    setState({ ...IDLE, status: 'starting' })
    try {
      const { export_id: id } = await backupApi.startExport(password)
      storeId(id)
      if (turnRef.current !== turn) return
      setState({ ...IDLE, status: 'building', id })
      follow(id)
    } catch (error) {
      if (turnRef.current === turn) end(error.message)
    } finally {
      busyRef.current = false
    }
  }

  const download = async () => {
    if (busyRef.current) return
    busyRef.current = true
    const turn = turnRef.current
    try {
      // The file expires: asking first keeps an error page from being saved as if it were the backup.
      await backupApi.fetchExport(state.id)
      if (turnRef.current !== turn) return
      openDownload(backupApi.exportDownloadUrl(state.id))
      storeId(null)
      setState((current) => ({ ...current, status: 'downloaded', error: '' }))
    } catch (error) {
      if (turnRef.current !== turn) return
      if (error.code === 'export_not_found') end(error.message)
      else setState((current) => ({ ...current, error: error.message }))
    } finally {
      busyRef.current = false
    }
  }

  return { state, start, download, reset: () => end() }
}
