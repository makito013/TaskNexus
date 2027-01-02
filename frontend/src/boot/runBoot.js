// Boots the layout this tab chose (see layoutChoice.js): V3 unless the choice is
// 'v2'. Any failure of V3 before render (chunk that does not load, bootV3 that
// rejects) falls back to V2. V2 receives the switch to V3 as a callback, so it
// does not touch the stored choice directly.
//
// `initLanguage` runs before the V3 is loaded, because its modules copy their texts on import. The V2 is always in pt-BR: it
// never asks for a language, and `resetLanguage` undoes the one of a V3 that failed.
export async function runBoot({
  layout,
  loadV3,
  loadV2,
  switchLayout,
  initLanguage = async () => {},
  resetLanguage = async () => {},
  onV3Error = console.error,
}) {
  const bootV2 = async () => {
    const mod = await loadV2()
    return mod.bootV2({ onSwitchToV3: () => switchLayout('v3') })
  }
  if (layout === 'v2') return bootV2()
  try {
    await initLanguage()
    const mod = await loadV3()
    return await mod.bootV3()
  } catch (err) {
    onV3Error(err)
    await resetLanguage()
    return bootV2()
  }
}
