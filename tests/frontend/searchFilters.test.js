import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import { hostApi } from '../../src/services/hostApi';
import DashboardView from '../../src/views/DashboardView.vue';
import AuditLogView from '../../src/views/AuditLogView.vue';

describe('DashboardView & AuditLogView search and filters', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
    });

    it('filters instances by search query, status, and version mode', async () => {
        vi.spyOn(hostApi, 'listInstances').mockResolvedValue({
            supervisorConnected: true,
            instances: [
                {
                    slug: 'crm-api',
                    name: 'CRM API',
                    port: 18000,
                    status: 'running',
                    versionMode: 'latest',
                    resolvedVersion: '0.43.1',
                    description: 'Customer database',
                },
                {
                    slug: 'blog-cms',
                    name: 'Blog CMS',
                    port: 18001,
                    status: 'stopped',
                    versionMode: 'pinned',
                    pinnedVersion: '0.39.0',
                    description: 'Marketing site',
                },
                {
                    slug: 'broken-app',
                    name: 'Broken App',
                    port: 18002,
                    status: 'error',
                    versionMode: 'latest',
                    resolvedVersion: '0.43.1',
                },
            ],
        });
        vi.spyOn(hostApi, 'listVersions').mockResolvedValue({ latestVersion: '0.43.1', versions: [] });

        const router = createRouter({
            history: createMemoryHistory(),
            routes: [{ path: '/', name: 'dashboard', component: DashboardView }],
        });
        await router.push('/');
        await router.isReady();

        const wrapper = mount(DashboardView, { global: { plugins: [router] } });
        await flushPromises();

        expect(wrapper.findAll('article')).toHaveLength(3);

        await wrapper.find('input[aria-label="Search instances"]').setValue('marketing');
        expect(wrapper.findAll('article')).toHaveLength(1);
        expect(wrapper.text()).toContain('Blog CMS');

        await wrapper.find('input[aria-label="Search instances"]').setValue('');
        await wrapper.find('select[aria-label="Filter by status"]').setValue('error');
        expect(wrapper.findAll('article')).toHaveLength(1);
        expect(wrapper.text()).toContain('Broken App');

        await wrapper.find('select[aria-label="Filter by status"]').setValue('all');
        await wrapper.find('select[aria-label="Filter by version mode"]').setValue('pinned');
        expect(wrapper.findAll('article')).toHaveLength(1);
        expect(wrapper.text()).toContain('Blog CMS');
    });

    it('filters audit logs by search query, action, and instance', async () => {
        vi.spyOn(hostApi, 'listAuditLogs').mockResolvedValue({
            items: [
                {
                    id: '1',
                    created: '2026-12-17 09:00:00',
                    action: 'instance.start',
                    instanceSlug: 'crm-api',
                    actor: 'admin@example.com',
                    details: 'Action start completed',
                },
                {
                    id: '2',
                    created: '2026-12-17 09:05:00',
                    action: 'instance.auto_restart',
                    instanceSlug: 'blog-cms',
                    actor: 'supervisor',
                    details: 'Recovered on retry attempt 1/3',
                },
                {
                    id: '3',
                    created: '2026-12-17 09:10:00',
                    action: 'host.settings',
                    instanceSlug: '',
                    actor: 'admin@example.com',
                    details: 'Updated global settings (maxCrashRetries=5)',
                },
            ],
        });

        const wrapper = mount(AuditLogView);
        await flushPromises();

        expect(wrapper.findAll('tbody tr')).toHaveLength(3);

        await wrapper.find('input[aria-label="Search audit log"]').setValue('retry');
        expect(wrapper.findAll('tbody tr')).toHaveLength(1);
        expect(wrapper.text()).toContain('blog-cms');

        await wrapper.find('input[aria-label="Search audit log"]').setValue('');
        await wrapper.find('select[aria-label="Filter by action"]').setValue('host.settings');
        expect(wrapper.findAll('tbody tr')).toHaveLength(1);
        expect(wrapper.text()).toContain('maxCrashRetries=5');

        await wrapper.find('select[aria-label="Filter by action"]').setValue('all');
        await wrapper.find('select[aria-label="Filter by instance"]').setValue('crm-api');
        expect(wrapper.findAll('tbody tr')).toHaveLength(1);
        expect(wrapper.text()).toContain('instance.start');
    });
});
