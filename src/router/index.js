import { createRouter, createWebHistory } from 'vue-router';
import { ref } from 'vue';
import { setUnauthorizedHandler } from '../services/hostApi';
import { useAuthStore } from '../stores/auth';
import { useToastStore } from '../stores/toast';

const DashboardView = () => import('../views/DashboardView.vue');
const ProxiesView = () => import('../views/ProxiesView.vue');
const VersionsView = () => import('../views/VersionsView.vue');
const AuditLogView = () => import('../views/AuditLogView.vue');
const LoginView = () => import('../views/LoginView.vue');
const NotFoundView = () => import('../views/NotFoundView.vue');

export const drawerOpen = ref(false);

export function createAppRouter() {
    const router = createRouter({
        history: createWebHistory(),
        routes: [
            { path: '/login', name: 'login', component: LoginView, meta: { public: true, title: 'Sign In | PocketHost' } },
            { path: '/setup', redirect: '/login' },
            { path: '/', name: 'dashboard', component: DashboardView, meta: { title: 'Instances | PocketHost' } },
            { path: '/proxies', name: 'proxies', component: ProxiesView, meta: { title: 'Proxies | PocketHost' } },
            { path: '/versions', name: 'versions', component: VersionsView, meta: { title: 'Versions | PocketHost' } },
            { path: '/audit', name: 'audit', component: AuditLogView, meta: { title: 'Audit Log | PocketHost' } },
            { path: '/pagenotfound', name: 'pagenotfound', component: NotFoundView, meta: { public: true, title: '404 | PocketHost' } },
            { path: '/:pathMatch(.*)*', name: 'not-found', component: NotFoundView, meta: { public: true, title: '404 | PocketHost' } },
        ],
    });

    router.beforeEach(async (to) => {
        const authStore = useAuthStore();
        await authStore.initialize();

        if (!to.meta?.public && !authStore.isAuthenticated) {
            return { name: 'login' };
        }
        if (to.name === 'login' && authStore.isAuthenticated) {
            return { name: 'dashboard' };
        }
        return true;
    });

    router.afterEach((to) => {
        drawerOpen.value = false;
        if (to.meta?.title && typeof document !== 'undefined') {
            document.title = to.meta.title;
        }
    });

    let handlingUnauthorized = false;
    setUnauthorizedHandler(() => {
        if (handlingUnauthorized) return;
        handlingUnauthorized = true;
        try {
            const authStore = useAuthStore();
            const wasAuthenticated = authStore.isAuthenticated;
            authStore.logout();
            drawerOpen.value = false;

            const current = router.currentRoute.value;
            if (current?.name !== 'login') {
                if (wasAuthenticated) {
                    useToastStore().warning('Session expired. Please sign in again.');
                }
                router.replace({ name: 'login' }).catch(() => {});
            }
        } finally {
            setTimeout(() => {
                handlingUnauthorized = false;
            }, 500);
        }
    });

    return router;
}
