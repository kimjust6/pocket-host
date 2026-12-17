import { defineStore } from 'pinia';
import { ref } from 'vue';
import { readJsonScript } from '../services/hostApi';

export const DEFAULT_SITE_NAME = 'PocketHost';

export const useConfigStore = defineStore('config', () => {
    const initialConfig = readJsonScript('app-config-data', {
        siteName: DEFAULT_SITE_NAME,
        routingMode: 'port',
        baseDomain: '',
        publicHost: '',
        localHost: '',
        navigation: [
            { title: 'Instances', url: '/' },
            { title: 'Proxies', url: '/proxies' },
            { title: 'Versions', url: '/versions' },
            { title: 'Audit Log', url: '/audit' },
            { title: 'Settings', url: '/settings' },
        ],
    });

    const siteName = ref(initialConfig.siteName || DEFAULT_SITE_NAME);
    const routingMode = ref(initialConfig.routingMode || 'port');
    const baseDomain = ref(initialConfig.baseDomain || '');
    const publicHost = ref(initialConfig.publicHost || '');
    const localHost = ref(initialConfig.localHost || '');
    const navigation = ref(initialConfig.navigation || []);

    function isLoopbackHost(hostname) {
        const clean = String(hostname || '').trim().toLowerCase();
        return !clean || clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '[::1]';
    }

    function getInstanceLocalUrl(inst) {
        if (!inst || !inst.port) return '';
        const browserHost = typeof window !== 'undefined' ? window.location.hostname : '';
        const host =
            publicHost.value ||
            localHost.value ||
            (!isLoopbackHost(browserHost) ? browserHost : '') ||
            browserHost ||
            'localhost';
        return `http://${host}:${inst.port}`;
    }

    function getInstanceNpmUrl(inst) {
        const domain = String(inst?.npmDomain || '').trim();
        if (!domain) return '';
        if (/^https?:\/\//i.test(domain)) {
            return domain.replace(/\/+$/, '');
        }
        return `https://${domain.replace(/\/+$/, '')}`;
    }

    function getInstanceBaseUrl(inst) {
        if (!inst) return '';
        if (inst.accessUrl) return inst.accessUrl;
        if (routingMode.value === 'subdomain' && baseDomain.value) {
            const proto = typeof window !== 'undefined' ? window.location.protocol : 'https:';
            return `${proto}//${inst.slug}.${baseDomain.value}`;
        }
        return getInstanceLocalUrl(inst);
    }

    return {
        siteName,
        routingMode,
        baseDomain,
        publicHost,
        localHost,
        navigation,
        getInstanceLocalUrl,
        getInstanceNpmUrl,
        getInstanceBaseUrl,
    };
});
