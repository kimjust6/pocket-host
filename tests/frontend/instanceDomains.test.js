import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import InstanceDetailDrawer from '../../src/components/InstanceDetailDrawer.vue';
import DashboardView from '../../src/views/DashboardView.vue';
import { hostApi } from '../../src/services/hostApi';
import { useConfigStore } from '../../src/stores/config';

describe('InstanceDetailDrawer Domains tab (NPM sync)', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
        vi.spyOn(hostApi, 'openLogStream').mockReturnValue(() => {});
    });

    it('loads linked NPM proxy host domains and updates NPM directly on save', async () => {
        vi.spyOn(hostApi, 'getNpmConfig').mockResolvedValue({
            configured: true,
            forwardHost: 'pocket-host',
        });
        vi.spyOn(hostApi, 'listNpmProxyHosts').mockResolvedValue({
            proxyHosts: [
                {
                    id: 42,
                    domain_names: ['old.example.com'],
                    forward_scheme: 'http',
                    forward_host: 'pocket-host',
                    forward_port: 18001,
                    certificate_id: 7,
                    ssl_forced: true,
                    http2_support: true,
                    allow_websocket_upgrade: true,
                    block_exploits: true,
                    caching_enabled: false,
                    advanced_config: '# custom',
                    locations: [],
                    meta: {},
                },
            ],
            certificates: [{ id: 7, nice_name: 'Wildcard Cert' }],
        });
        const updateSpy = vi.spyOn(hostApi, 'updateNpmProxyHost').mockResolvedValue({
            proxyHost: {
                id: 42,
                domain_names: ['new.example.com', 'api.example.com'],
                forward_host: 'pocket-host',
                forward_port: 18001,
                certificate_id: 7,
                ssl_forced: true,
                http2_support: true,
                allow_websocket_upgrade: true,
            },
        });

        const wrapper = mount(InstanceDetailDrawer, {
            props: {
                instance: {
                    slug: 'app1',
                    name: 'App One',
                    port: 18001,
                    npmProxyHostId: 42,
                    versionMode: 'latest',
                    autostart: true,
                },
                tab: 'domains',
            },
            global: {
                stubs: { 'router-link': true },
            },
        });
        await flushPromises();

        const subInput = wrapper.find('input[aria-label="Subdomain"]');
        const rootInput = wrapper.find('input[aria-label="Domain"]');
        expect(subInput.element.value).toBe('old');
        expect(rootInput.element.value).toBe('example.com');

        await subInput.setValue('new, api');
        await wrapper.find('select[aria-label="Destination scheme"]').setValue('https');
        await wrapper.find('input[aria-label="Destination host"]').setValue('192.168.1.99');
        await wrapper.find('input[aria-label="Destination port"]').setValue(18055);
        await wrapper.find('form').trigger('submit.prevent');
        await flushPromises();

        expect(updateSpy).toHaveBeenCalledWith(
            42,
            expect.objectContaining({
                instanceSlug: 'app1',
                proxyHost: expect.objectContaining({
                    domain_names: ['new.example.com', 'api.example.com'],
                    forward_scheme: 'https',
                    forward_host: '192.168.1.99',
                    forward_port: 18055,
                    certificate_id: 7,
                    advanced_config: '# custom',
                }),
            })
        );
        expect(wrapper.emitted('domains-updated')).toBeTruthy();
    });

    it('creates a new NPM proxy host when none is linked yet', async () => {
        vi.spyOn(hostApi, 'getNpmConfig').mockResolvedValue({
            configured: true,
            forwardHost: '192.168.1.50',
        });
        vi.spyOn(hostApi, 'listNpmProxyHosts').mockResolvedValue({
            proxyHosts: [],
            certificates: [],
        });
        const createSpy = vi.spyOn(hostApi, 'createNpmProxyHost').mockResolvedValue({
            proxyHost: {
                id: 99,
                domain_names: ['test.jkim.win'],
                forward_host: '192.168.1.50',
                forward_port: 18002,
            },
        });

        const wrapper = mount(InstanceDetailDrawer, {
            props: {
                instance: {
                    slug: 'test',
                    name: 'Test',
                    port: 18002,
                    npmProxyHostId: 0,
                    versionMode: 'latest',
                    autostart: true,
                },
                tab: 'domains',
            },
            global: {
                stubs: { 'router-link': true },
            },
        });
        await flushPromises();

        const subInput = wrapper.find('input[aria-label="Subdomain"]');
        const rootInput = wrapper.find('input[aria-label="Domain"]');
        await subInput.setValue('test');
        await rootInput.setValue('jkim.win');
        await wrapper.find('form').trigger('submit.prevent');
        await flushPromises();

        expect(createSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                instanceSlug: 'test',
                proxyHost: expect.objectContaining({
                    domain_names: ['test.jkim.win'],
                    forward_host: '192.168.1.50',
                    forward_port: 18002,
                }),
            })
        );
    });

    it('supports ?project=app1&tab=domains in DashboardView', async () => {
        vi.spyOn(hostApi, 'listInstances').mockResolvedValue({
            supervisorConnected: true,
            instances: [
                {
                    slug: 'app1',
                    name: 'App One',
                    port: 18001,
                    status: 'running',
                    versionMode: 'latest',
                    autostart: true,
                },
            ],
        });
        vi.spyOn(hostApi, 'listVersions').mockResolvedValue({ latestVersion: '0.39.6', versions: [] });
        vi.spyOn(hostApi, 'getNpmConfig').mockResolvedValue({ configured: false });

        const router = createRouter({
            history: createMemoryHistory(),
            routes: [
                { path: '/', name: 'dashboard', component: DashboardView },
                { path: '/proxies', name: 'proxies', component: { template: '<div />' } },
            ],
        });
        await router.push('/?project=app1&tab=domains');
        await router.isReady();

        const wrapper = mount(DashboardView, { global: { plugins: [router] } });
        await flushPromises();

        const domainsTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('Domains'));
        expect(domainsTab).toBeTruthy();
        expect(domainsTab.classes()).toContain('tab-active');
    });

    it('defaults to <slug>.<baseDomain>, *.baseDomain cert, and Force SSL, while allowing custom domain and cert selection', async () => {
        const configStore = useConfigStore();
        configStore.baseDomain = 'jkim.win';

        vi.spyOn(hostApi, 'getNpmConfig').mockResolvedValue({
            configured: true,
            forwardHost: '192.168.1.50',
        });
        vi.spyOn(hostApi, 'listNpmProxyHosts').mockResolvedValue({
            proxyHosts: [],
            certificates: [
                { id: 3, nice_name: 'Other Cert', domain_names: ['other.com'] },
                { id: 12, nice_name: '*.jkim.win', domain_names: ['*.jkim.win', 'jkim.win'] },
            ],
        });
        const createSpy = vi.spyOn(hostApi, 'createNpmProxyHost').mockResolvedValue({
            proxyHost: {
                id: 55,
                domain_names: ['custom.otherdomain.com'],
                forward_host: '192.168.1.50',
                forward_port: 18000,
                certificate_id: 3,
                ssl_forced: true,
            },
        });

        const wrapper = mount(InstanceDetailDrawer, {
            props: {
                instance: {
                    slug: 'test',
                    name: 'Test',
                    port: 18000,
                    npmProxyHostId: 0,
                    versionMode: 'latest',
                    autostart: true,
                },
                tab: 'domains',
            },
            global: {
                stubs: { 'router-link': true },
            },
        });
        await flushPromises();

        const subInputs = wrapper.findAll('input[aria-label="Subdomain"]');
        const rootInputs = wrapper.findAll('input[aria-label="Domain"]');
        const certSelect = wrapper.find('select[aria-label="SSL certificate"]');
        expect(subInputs[0].element.value).toBe('test');
        expect(rootInputs[0].element.value).toBe('jkim.win');
        expect(certSelect.element.value).toBe('12');

        const addDomainBtn = wrapper.findAll('button').find((b) => b.text().includes('+ Add Domain'));
        expect(addDomainBtn).toBeTruthy();
        await addDomainBtn.trigger('click');

        const allSubs = wrapper.findAll('input[aria-label="Subdomain"]');
        const allRoots = wrapper.findAll('input[aria-label="Domain"]');
        expect(allSubs.length).toBe(2);
        expect(allRoots[1].element.value).toBe('jkim.win');

        await allSubs[1].setValue('api');
        await allSubs[0].setValue('custom');
        await allRoots[0].setValue('otherdomain.com');
        await certSelect.setValue('3');
        await wrapper.find('form').trigger('submit.prevent');
        await flushPromises();

        expect(createSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                instanceSlug: 'test',
                proxyHost: expect.objectContaining({
                    domain_names: ['custom.otherdomain.com', 'api.jkim.win'],
                    certificate_id: 3,
                    ssl_forced: true,
                }),
            })
        );
    });
});
