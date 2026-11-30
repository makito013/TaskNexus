// Boots the layout this tab chose (see layoutChoice.js): V3 unless the choice is
// 'v2'. Any failure of V3 before render (chunk that does not load, bootV3 that
// rejects) falls back to V2. Each layout receives the switch to the other one as
// a callback, so neither of them touches the stored choice directly.
export async function runBoot({ layout, loadV3, loadV2, switchLayout, onV3Error = console.error }) {
  const bootV2 = async () => {
    const mod = await loadV2()
    return mod.bootV2({ onSwitchToV3: () => switchLayout('v3') })
  }
  if (layout === 'v2') return bootV2()
  try {
    const mod = await loadV3()
    return await mod.bootV3({ onSwitchToV2: () => switchLayout('v2') })
  } catch (err) {
    onV3Error(err)
    return bootV2()
  }
}
