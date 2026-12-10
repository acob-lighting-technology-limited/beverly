import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { initSeason } from '@beverly/tokens/season';
import { router } from './router';
import { useStaffAuthStore } from './stores/auth';
import { sessionChange } from '../../../src/services/session-sync.mjs';
import { ACCESS_DENIED_EVENT, STAFF_ACCESS_TOKEN_KEY } from './lib/api';
import { getDeferredInstallPrompt, initLocale, initTheme } from '@beverly/tokens';

import '@beverly/tokens/tokens.css';
import '@beverly/tokens/theme.css';
import '@beverly/tokens/wallet.css';
import './styles/app.css';

initTheme('dark');
initLocale();
getDeferredInstallPrompt();

function initQualitySettings() {
    try {
        const saved = JSON.parse(localStorage.getItem('beverly.admin.qualitySettings') || '{}');
        document.documentElement.dataset.adminDensity = saved.density === 'compact' ? 'compact' : 'comfortable';
        document.documentElement.dataset.adminReduceMotion = saved.reduceMotion ? 'true' : 'false';
        document.documentElement.dataset.adminStickyTables = saved.stickyTables === false ? 'false' : 'true';
        document.documentElement.dataset.adminAutoRefresh = saved.autoRefresh === false ? 'false' : 'true';
    } catch {
        document.documentElement.dataset.adminDensity = 'comfortable';
        document.documentElement.dataset.adminReduceMotion = 'false';
        document.documentElement.dataset.adminStickyTables = 'true';
        document.documentElement.dataset.adminAutoRefresh = 'true';
    }
}

initQualitySettings();

const app = createApp(App);
app.use(createPinia());
app.use(router);

// A sign-in or sign-out in another tab changes who this tab's requests run as.
window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== STAFF_ACCESS_TOKEN_KEY) return;
    const auth = useStaffAuthStore();
    if (!auth.isAuthenticated || !auth.user) return;
    const token = localStorage.getItem(STAFF_ACCESS_TOKEN_KEY);
    if (sessionChange(auth.user.id, token) === 'reload') window.location.reload();
    else auth.accessToken = token;
});
// The server refused something this screen offered, so the role may have changed. Reload it.
window.addEventListener(ACCESS_DENIED_EVENT, () => {
    void useStaffAuthStore().refreshSession().catch(() => undefined);
});

app.mount('#app');
initSeason({ override: import.meta.env.VITE_SEASONAL_THEME });
