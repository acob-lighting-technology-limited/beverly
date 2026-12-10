import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { initSeason } from '@beverly/tokens/season';
import { router } from './router';
import { initLocale, initTheme } from '@beverly/tokens';

import '@beverly/tokens/tokens.css';
import '@beverly/tokens/theme.css';
import '@beverly/tokens/wallet.css';
import './styles/app.css';

initTheme('dark');
initLocale();

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.mount('#app');
initSeason({ override: import.meta.env.VITE_SEASONAL_THEME });
