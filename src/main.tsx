import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App.tsx';
import './index.css';
import './wide-layout.css';

const HONEYCOMB_BUILD = '2026-10-18-qr-spinner-fix-1';
console.info('[Honeycomb] Build:', HONEYCOMB_BUILD);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
