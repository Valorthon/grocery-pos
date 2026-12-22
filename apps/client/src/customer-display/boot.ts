import { createApp } from 'vue';
import { pageTitle } from '@/router/page-title';
import CustomerDisplay from './CustomerDisplay.vue';

/**
 * The customer display is an app of its own (#603): no router, stores or
 * session check, so nothing on the customer's screen can send it to Login,
 * raise a toast or call the API. `main.ts` starts it instead of the app at
 * `CUSTOMER_DISPLAY_PATH`.
 */
export function startCustomerDisplay(root: string | Element) {
    document.title = pageTitle('Customer display');
    const app = createApp(CustomerDisplay);
    app.mount(root);
    return app;
}
