import { useEffect, useState } from 'react'
import { backupApi } from '../services/backupApi.js'

// Kept by device: notifications are turned on again in each one.
export const SEEN_IMPORT_KEY = 'tasknexus:backup-import-seen'

const seenImport = () => {
  try { return window.localStorage.getItem(SEEN_IMPORT_KEY) } catch { return null }
}

// What the import applied by the last restart left to do.
//   lastImport: null while there is none or it is not known
//   seen: this device already dismissed its notice
export function useLastImport() {
  const [lastImport, setLastImport] = useState(null)
  const [seen, setSeen] = useState(seenImport)

  useEffect(() => {
    let mounted = true
    // Only a reminder: without an answer the screen works the same.
    backupApi.fetchLastImport().then((body) => { if (mounted) setLastImport(body.last_import) }, () => {})
    return () => { mounted = false }
  }, [])

  const dismiss = () => {
    const id = String(lastImport.imported_at)
    setSeen(id)
    try { window.localStorage.setItem(SEEN_IMPORT_KEY, id) } catch { /* it comes back on the next visit */ }
  }

  return { lastImport, seen: lastImport !== null && seen === String(lastImport.imported_at), dismiss }
}
