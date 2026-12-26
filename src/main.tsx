import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { SingleScreen } from './ui/SingleScreen'
import './styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode><SingleScreen><App /></SingleScreen></StrictMode>)
