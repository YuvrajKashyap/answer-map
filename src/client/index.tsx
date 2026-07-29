import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { AnswerMapApp } from './answer-map-app.tsx'

const root = document.getElementById('root')

if (!root) {
  throw new Error('Answer Map root element was not found')
}

createRoot(root).render(
  <StrictMode>
    <AnswerMapApp />
  </StrictMode>,
)
