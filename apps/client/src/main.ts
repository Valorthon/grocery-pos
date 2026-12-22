import { setSessionExpiredHandler } from '@/axios';
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from '@/router';
import { useAuthStore } from '@/stores/auth';
import { isCustomerDisplayPath } from '@/customer-display/channel';
// The Fresh market fonts are declared in assets/main.css (#153): bundled
// with the app, latin and latin-ext only, never from Google Fonts (#26).
import './assets/main.css';

function startApp() {
    const app = createApp(App);

    app.use(createPinia());
    // Start re-reading the logged-in user's roles right away; the router's
    // guard awaits the same request before the first navigation resolves.
    const auth = useAuthStore();
    setSessionExpiredHandler(() => auth.logout('Please log in to continue'));
    void auth.initSession();
    app.use(router);

    app.mount('#app');
}

// The customer's screen (#603) is an app of its own: no session, no router.
if (isCustomerDisplayPath(window.location.pathname)) {
    void import('./customer-display/boot').then(({ startCustomerDisplay }) =>
        startCustomerDisplay('#app'),
    );
} else startApp();

// New workers wait for old tabs to close; an update never reloads an active checkout.
if (import.meta.env.PROD) {
    void import('./offline/pwa-source').then(({ registerOfflineWorker }) =>
        registerOfflineWorker(),
    );
}
