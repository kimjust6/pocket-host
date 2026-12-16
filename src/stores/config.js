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
        navigation: [
            { title: 'Instances', url: '/' },
            { title: 'Proxies', url: '/proxies' },
            { title: 'Versions', url: '/versions' },
            { title: 'Audit Log', url: '/audit' },
        ],
    });

    const siteName = ref(initialConfig.siteName || DEFAULT_SITE_NAME);
    const routingMode = ref(initialConfig.routingMode || 'port');
    const baseDomain = ref(initialConfig.baseDomain || '');
    const publicHost = ref(initialConfig.publicHost || '');
    const navigation = ref(initialConfig.navigation || []);

    function getInstanceBaseUrl(inst) {
        if (!inst) return '';
        if (inst.accessUrl) return inst.accessUrl;
        if (routingMode.value === 'subdomain' && baseDomain.value) {
            const proto = typeof window !== 'undefined' ? window.location.protocol : 'https:';
            return `${proto}//${inst.slug}.${baseDomain.value}`;
        }
        const host =
            publicHost.value ||
            (typeof window !== 'undefined' ? window.location.hostname : 'localhost');
        const proto = typeof window !== 'undefined' ? window.location.protocol : 'http:';
        return `${proto}//${host}:${inst.port}`;
    }

    return {
        siteName,
        routingMode,
        baseDomain,
        publicHost,
        navigation,
        getInstanceBaseUrl,
    };
});
