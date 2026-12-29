import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Shell } from './components/Shell'
import { lazyPage } from './lib/lazyPage'
import { DashboardPage } from './pages/Dashboard'

// Case Files is the landing page and stays in the entry chunk. The other pages
// load on first visit, so Compare's chart library ships only in its own chunk.
const PromptScanPage = lazyPage(() => import('./pages/PromptScan').then((page) => page.PromptScanPage))
const TraceInspectorPage = lazyPage(() => import('./pages/TraceInspector').then((page) => page.TraceInspectorPage))
const ComparePage = lazyPage(() => import('./pages/Compare').then((page) => page.ComparePage))
const EvasionLabPage = lazyPage(() => import('./pages/EvasionLab').then((page) => page.EvasionLabPage))

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<DashboardPage />} />
          <Route path="scan" element={<PromptScanPage />} />
          <Route path="traces" element={<TraceInspectorPage />} />
          <Route path="compare" element={<ComparePage />} />
          <Route path="evasion" element={<EvasionLabPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
