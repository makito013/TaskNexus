// Client of the server itself (`/api/system/*`).

export const systemApi = {
  // { product, api_version, version, mode, admin: { system, import_backup } }
  async getSystemInfo() {
    const response = await fetch('/api/system/info')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  },
}
