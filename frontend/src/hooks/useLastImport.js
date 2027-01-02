import { useEffect, useState } from 'react'
import { backupApi } from '../services/backupApi.js'

// Kept by device: notifications are turned on again in each one.
export const SEEN_IMPORT_KEY = 'tasknexus:backup-import-seen'
export const SEEN_FAILURE_KEY = 'tasknexus:backup-import-failure-seen'

const stored = (key) => {
  try { return window.localStorage.getItem(key) } catch { return null }
}

// Something the last restart left to say, or null while there is nothing or it is not known. `idOf` tells one notice
// from the next; `seen`: this device already dismissed this one.
function useNotice(key, load, idOf) {
  const [notice, setNotice] = useState(null)
  const [seenId, setSeenId] = useState(() => stored(key))

  useEffect(() => {
    let mounted = true
    // Only a reminder: without an answer the screen works the same.
    load().then((found) => { if (mounted) setNotice(found) }, () => {})
    return () => { mounted = false }
  }, [load])

  const dismiss = () => {
    const id = String(idOf(notice))
    setSeenId(id)
    try { window.localStorage.setItem(key, id) } catch { /* it comes back on the next visit */ }
  }

  return { notice, seen: notice !== null && seenId === String(idOf(notice)), dismiss }
}

const loadLastImport = () => backupApi.fetchLastImport().then((body) => body.last_import)
const loadFailure = () => backupApi.fetchImportState().then((body) => body.last_error)

// What the import applied by the last restart left to do.
export function useLastImport() {
  const { notice, ...rest } = useNotice(SEEN_IMPORT_KEY, loadLastImport, (lastImport) => lastImport.imported_at)
  return { lastImport: notice, ...rest }
}

// An import the last restart could not apply.
export function useFailedImport() {
  const { notice, seen, dismiss } = useNotice(SEEN_FAILURE_KEY, loadFailure, (failure) => failure.failed_at)
  return { failed: notice !== null && !seen, dismiss }
}
