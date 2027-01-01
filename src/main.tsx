import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/router';
import { watchSystemTheme } from '@/modules/theme';
import '@/styles/tokens.css';

const container = document.getElementById('root');
if (container === null) throw new Error('Missing #root element');

watchSystemTheme();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
