import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { preloadBloom } from '@/app/bloom-screens';
import { App, router } from '@/app/router';
import { isBloomOn, takeBloomSetting } from '@/modules/bloom/setting';
import { watchSystemTheme } from '@/modules/theme';
import '@/styles/tokens.css';

const container = document.getElementById('root');
if (container === null) throw new Error('Missing #root element');

// Sync both window.location and the router's history before mounting, so the setting never stays.
const address = takeBloomSetting(window.location.href);
if (address !== null) router.history.replace(address, window.history.state);
preloadBloom();

// Behind the design before Bloom, the page keeps its own colour.
if (!isBloomOn()) document.body.style.background = 'var(--bg)';

watchSystemTheme();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
