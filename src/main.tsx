import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/router';
import { takeBloomSetting } from '@/modules/bloom/setting';
import { watchSystemTheme } from '@/modules/theme';
import '@/styles/tokens.css';

const container = document.getElementById('root');
if (container === null) throw new Error('Missing #root element');

// Before the router reads the address, so the setting never stays in it.
const address = takeBloomSetting(window.location.href);
if (address !== null) window.history.replaceState(window.history.state, '', address);

watchSystemTheme();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
