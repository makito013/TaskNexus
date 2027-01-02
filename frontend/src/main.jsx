import './index.css'
import { readLayoutChoice, switchLayout } from './boot/layoutChoice.js'
import { runBoot } from './boot/runBoot.js'
import { initLanguage, resetLanguage } from './i18n/index.js'

// One build holds both layouts and the choice is made at run time (V3 by
// default, V2 while this tab asked for it). Each layout is its own lazy chunk,
// reached only through the dynamic imports below, so a tab downloads the layout
// it boots and not the other one. Guarded by main.source.test.js.
runBoot({
  layout: readLayoutChoice(),
  loadV3: () => import('./layouts/v3/bootV3.jsx'),
  loadV2: () => import('./boot/bootV2.jsx'),
  switchLayout,
  initLanguage,
  resetLanguage,
})
