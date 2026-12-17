import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import { useConfigStore } from '../../src/stores/config';
import { useHostStore } from '../../src/stores/host';
import { hostApi } from '../../src/services/hostApi';
import DashboardView from '../../src/views/DashboardView.vue';

describe('PocketHost Vue stores', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
    });

    it('computes instance URLs in port and subdomain routing modes', () => {
        const config = useConfigStore();
        config.routingMode = 'port';
        config.publicHost = '192.168.1.50';
        expect(config.getInstanceBaseUrl({ slug: 'demo', port: 18005 })).toBe('http://192.168.1.50:18005');

        config.routingMode = 'subdomain';
        config.baseDomain = 'pb.example.com';
        expect(config.getInstanceBaseUrl({ slug: 'demo', port: 18005 })).toBe('http://demo.pb.example.com');
    });

    it('tracks running and outdated latest instances in hostStore', async () => {
        vi.spyOn(hostApi, 'listInstances').mockResolvedValue({
            supervisorConnected: true,
            instances: [
                { slug: 'app1', status: 'running', versionMode: 'latest', resolvedVersion: '0.39.6' },
                { slug: 'app2', status: 'stopped', versionMode: 'pinned', resolvedVersion: '0.38.0' },
            ],
        });
        vi.spyOn(hostApi, 'listVersions').mockResolvedValue({
            latestVersion: '0.39.10',
            versions: [{ version: '0.39.10', isLatest: true, isDownloaded: false }],
            remoteError: '',
        });

        const host = useHostStore();
        await host.fetchInstances();
        await host.fetchVersions(false);

        expect(host.runningCount).toBe(1);
        expect(host.latestTrackedCount).toBe(1);
        expect(host.outdatedLatestCount).toBe(1);
    });

    it('computes local LAN URL and NPM domain URL for instances', () => {
        const config = useConfigStore();
        config.publicHost = '';
        config.localHost = '192.168.68.75';

        expect(config.getInstanceLocalUrl({ slug: 'app1', port: 18000 })).toBe('http://192.168.68.75:18000');
        expect(config.getInstanceNpmUrl({ slug: 'app1', port: 18000, npmDomain: 'app1.jkim.win' })).toBe('https://app1.jkim.win');
        expect(config.getInstanceNpmUrl({ slug: 'app1', port: 18000, npmDomain: '' })).toBe('');

        config.publicHost = '10.0.0.5';
        expect(config.getInstanceLocalUrl({ slug: 'app1', port: 18000 })).toBe('http://10.0.0.5:18000');
    });

    it('renders local and NPM domain open links on DashboardView when running', async () => {
        const config = useConfigStore();
        config.localHost = '192.168.68.75';

        vi.spyOn(hostApi, 'listInstances').mockResolvedValue({
            supervisorConnected: true,
            instances: [
                {
                    slug: 'with-domain',
                    name: 'With Domain',
                    port: 18000,
                    status: 'running',
                    versionMode: 'latest',
                    autostart: true,
                    npmDomain: 'with-domain.jkim.win',
                },
                {
                    slug: 'local-only',
                    name: 'Local Only',
                    port: 18001,
                    status: 'running',
                    versionMode: 'latest',
                    autostart: true,
                    npmDomain: '',
                },
            ],
        });
        vi.spyOn(hostApi, 'listVersions').mockResolvedValue({ latestVersion: '0.39.6', versions: [] });

        const router = createRouter({
            history: createMemoryHistory(),
            routes: [
                { path: '/', name: 'dashboard', component: DashboardView },
                { path: '/proxies', name: 'proxies', component: { template: '<div />' } },
            ],
        });
        await router.push('/');
        await router.isReady();

        const wrapper = mount(DashboardView, { global: { plugins: [router] } });
        await flushPromises();

        const links = wrapper.findAll('a[target="_blank"]').map((a) => ({
            text: a.text().trim(),
            href: a.attributes('href'),
        }));

        expect(links).toContainEqual({
            text: 'Local /_/ ↗',
            href: 'http://192.168.68.75:18000/_/',
        });
        expect(links).toContainEqual({
            text: 'Domain /_/ ↗',
            href: 'https://with-domain.jkim.win/_/',
        });
        expect(links).toContainEqual({
            text: 'Local /_/ ↗',
            href: 'http://192.168.68.75:18001/_/',
        });
        expect(links.length).toBe(3);
    });
});
