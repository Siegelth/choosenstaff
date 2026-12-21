/// <reference types="vite-plugin-pwa/client" />

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import '@fontsource/fusion-pixel-12px-proportional-sc/400.css'
import './index.css'
import CloudGate from './CloudGate.tsx'

const updateServiceWorker = registerSW({
  immediate: true,
  onNeedRefresh: () => void updateServiceWorker(true),
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CloudGate />
  </StrictMode>,
)
