import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import DashboardView from '../../src/views/DashboardView.vue';
import { hostApi } from '../../src/services/hostApi';

function makeRouter() {
    return createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/', name: 'dashboard', component: DashboardView }],
    });
}

describe('DashboardView query param panel & tab sync', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
        vi.spyOn(hostApi, 'listInstances').mockResolvedValue({
            supervisorConnected: true,
            instances: [
                {
                    slug: 'app1',
                    name: 'App One',
                    port: 18001,
                    status: 'running',
                    versionMode: 'latest',
                    resolvedVersion: '0.39.6',
                    autostart: true,
                },
            ],
        });
        vi.spyOn(hostApi, 'listVersions').mockResolvedValue({
            latestVersion: '0.39.6',
            versions: [{ version: '0.39.6', isLatest: true, isDownloaded: true }],
            remoteError: '',
        });
        vi.spyOn(hostApi, 'openLogStream').mockReturnValue(() => {});
    });

    it('syncs project and tab query params when opening, switching tabs, and closing the drawer', async () => {
        const router = makeRouter();
        await router.push('/');
        await router.isReady();

        const wrapper = mount(DashboardView, {
            global: {
                plugins: [router],
            },
        });
        await flushPromises();

        // Open instance drawer via "Logs & Settings" button
        const openBtn = wrapper.findAll('button').find((b) => b.text().includes('Logs & Settings'));
        expect(openBtn).toBeTruthy();
        await openBtn.trigger('click');
        await flushPromises();

        expect(router.currentRoute.value.query).toEqual({ project: 'app1', tab: 'settings' });

        // Switch to Logs tab
        const logsTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('Logs'));
        expect(logsTab).toBeTruthy();
        await logsTab.trigger('click');
        await flushPromises();

        expect(router.currentRoute.value.query).toEqual({ project: 'app1', tab: 'logs' });

        // Switch to Danger Zone tab
        const dangerTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('Danger Zone'));
        expect(dangerTab).toBeTruthy();
        await dangerTab.trigger('click');
        await flushPromises();

        expect(router.currentRoute.value.query).toEqual({ project: 'app1', tab: 'danger' });

        // Close drawer
        const closeBtn = wrapper.find('button[aria-label="Close details"]');
        await closeBtn.trigger('click');
        await flushPromises();

        expect(router.currentRoute.value.query).toEqual({});
    });

    it('opens the matching project and tab from initial URL query params', async () => {
        const router = makeRouter();
        await router.push('/?project=app1&tab=logs');
        await router.isReady();

        const wrapper = mount(DashboardView, {
            global: {
                plugins: [router],
            },
        });
        await flushPromises();

        const logsTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('Logs'));
        expect(logsTab).toBeTruthy();
        expect(logsTab.classes()).toContain('tab-active');
    });

    it('syncs panel=create query param when opening and closing the create instance modal', async () => {
        const router = makeRouter();
        await router.push('/');
        await router.isReady();

        const wrapper = mount(DashboardView, {
            global: {
                plugins: [router],
            },
        });
        await flushPromises();

        const newBtn = wrapper.findAll('button').find((b) => b.text().includes('+ New Instance'));
        expect(newBtn).toBeTruthy();
        await newBtn.trigger('click');
        await flushPromises();

        expect(router.currentRoute.value.query).toEqual({ panel: 'create' });
        expect(wrapper.find('dialog.modal').classes()).toContain('modal-open');

        const cancelBtn = wrapper.findAll('dialog.modal button').find((b) => b.text().trim() === 'Cancel');
        expect(cancelBtn).toBeTruthy();
        await cancelBtn.trigger('click');
        await flushPromises();

        expect(router.currentRoute.value.query).toEqual({});
        expect(wrapper.find('dialog.modal').classes()).not.toContain('modal-open');
    });
});
