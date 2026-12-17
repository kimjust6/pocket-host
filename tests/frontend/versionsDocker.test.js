import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import DashboardView from '../../src/views/DashboardView.vue';
import { hostApi } from '../../src/services/hostApi';

describe('DashboardView Docker image release check and upgrade buttons', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
        vi.spyOn(hostApi, 'listInstances').mockResolvedValue({
            instances: [],
            supervisorConnected: true,
        });
        vi.spyOn(hostApi, 'listVersions').mockResolvedValue({
            latestVersion: '0.43.1',
            versions: [],
            remoteError: '',
        });
    });

    it('checks Docker Hub release and triggers Docker image upgrade on the instances page', async () => {
        const router = createRouter({
            history: createMemoryHistory(),
            routes: [
                { path: '/', component: DashboardView },
                { path: '/proxies', component: { template: '<div />' } },
            ],
        });
        await router.push('/');
        await router.isReady();

        const checkSpy = vi.spyOn(hostApi, 'checkDockerRelease').mockResolvedValue({
            image: 'mletemps/pocket-host',
            currentVersion: '1.0.5',
            latestVersion: '1.0.7',
            lastUpdated: '2026-12-16T20:00:00Z',
            updateAvailable: true,
            updateConfigured: true,
        });
        const updateSpy = vi.spyOn(hostApi, 'updateDockerImage').mockResolvedValue({
            ok: true,
            method: 'docker-socket',
            message: 'Pulled mletemps/pocket-host:latest and started container upgrade.',
        });

        const wrapper = mount(DashboardView, {
            global: {
                plugins: [router],
            },
        });
        await flushPromises();

        const checkBtn = wrapper.findAll('button').find((b) => b.text().includes('Check Docker Release'));
        const updateBtn = wrapper.findAll('button').find((b) => b.text().includes('Upgrade Docker Image'));
        expect(checkBtn).toBeTruthy();
        expect(updateBtn).toBeTruthy();

        await checkBtn.trigger('click');
        await flushPromises();
        expect(checkSpy).toHaveBeenCalledTimes(1);
        expect(wrapper.text()).toContain('Update available: v1.0.7');

        await updateBtn.trigger('click');
        await flushPromises();
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(wrapper.text()).toContain('Pulled mletemps/pocket-host:latest and started container upgrade.');
    });
});
