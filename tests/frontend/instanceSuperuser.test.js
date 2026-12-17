import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import InstanceDetailDrawer from '../../src/components/InstanceDetailDrawer.vue';
import { hostApi } from '../../src/services/hostApi';
import { useHostStore } from '../../src/stores/host';

const BASE_INSTANCE = {
    slug: 'app1',
    name: 'App One',
    port: 18001,
    versionMode: 'latest',
    autostart: true,
    superuserEmail: 'admin@pockethost.local',
    envVars: {},
};

describe('InstanceDetailDrawer superuser credentials settings', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
        vi.spyOn(hostApi, 'openLogStream').mockReturnValue(() => {});
    });

    it('pre-fills superuser email and updates credentials via hostApi', async () => {
        const hostStore = useHostStore();
        hostStore.instances = [{ ...BASE_INSTANCE }];

        const spy = vi.spyOn(hostApi, 'updateInstanceSuperuser').mockResolvedValue({
            ok: true,
            superuserEmail: 'operator@example.com',
        });

        const wrapper = mount(InstanceDetailDrawer, {
            props: { instance: BASE_INSTANCE, tab: 'settings' },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        const emailInput = wrapper.find('input[aria-label="Instance superuser email"]');
        const passwordInput = wrapper.find('input[aria-label="Instance superuser password"]');
        expect(emailInput.element.value).toBe('admin@pockethost.local');

        await emailInput.setValue('operator@example.com');
        await passwordInput.setValue('supersecret123');
        const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('Update Credentials'));
        await saveBtn.trigger('click');
        await flushPromises();

        expect(spy).toHaveBeenCalledWith('app1', {
            email: 'operator@example.com',
            password: 'supersecret123',
        });
        expect(passwordInput.element.value).toBe('');
        expect(hostStore.instances[0].superuserEmail).toBe('operator@example.com');
        expect(wrapper.text()).toContain('Updated superuser credentials for operator@example.com.');
    });

    it('validates password length before calling API', async () => {
        const spy = vi.spyOn(hostApi, 'updateInstanceSuperuser');
        const wrapper = mount(InstanceDetailDrawer, {
            props: { instance: BASE_INSTANCE, tab: 'settings' },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        await wrapper.find('input[aria-label="Instance superuser email"]').setValue('operator@example.com');
        await wrapper.find('input[aria-label="Instance superuser password"]').setValue('short');
        const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('Update Credentials'));
        await saveBtn.trigger('click');
        await flushPromises();

        expect(spy).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain('Password must be at least 10 characters.');
    });

    it('pre-fills and emits instance description on Apply Changes', async () => {
        const wrapper = mount(InstanceDetailDrawer, {
            props: {
                instance: { ...BASE_INSTANCE, description: 'Initial notes' },
                tab: 'settings',
            },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        const descInput = wrapper.find('textarea[aria-label="Instance description"]');
        expect(descInput.element.value).toBe('Initial notes');

        await descInput.setValue('Updated backend for CRM');
        const applyBtn = wrapper.findAll('button').find((b) => b.text().includes('Apply Changes'));
        await applyBtn.trigger('click');

        expect(wrapper.emitted('update')).toBeTruthy();
        expect(wrapper.emitted('update')[0]).toEqual([
            'app1',
            {
                versionMode: 'latest',
                pinnedVersion: '',
                autostart: true,
                envVars: {},
                description: 'Updated backend for CRM',
            },
        ]);
    });
});
