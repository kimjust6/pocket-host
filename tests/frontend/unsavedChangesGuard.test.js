import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import InstanceDetailDrawer from '../../src/components/InstanceDetailDrawer.vue';
import { hostApi } from '../../src/services/hostApi';

const BASE_INSTANCE = {
    slug: 'app1',
    name: 'App One',
    port: 18001,
    versionMode: 'latest',
    autostart: true,
    envVars: { EXISTING: '1' },
};

describe('InstanceDetailDrawer unsaved changes guard', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
        vi.spyOn(hostApi, 'openLogStream').mockReturnValue(() => {});
    });

    it('closes immediately when no fields were modified', async () => {
        const wrapper = mount(InstanceDetailDrawer, {
            props: { instance: BASE_INSTANCE, tab: 'settings' },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        await wrapper.find('button[aria-label="Close details"]').trigger('click');
        expect(wrapper.emitted('close')).toBeTruthy();
        expect(wrapper.find('dialog.modal').classes()).not.toContain('modal-open');
    });

    it('prompts to save or discard when closing with unsaved settings changes, and discards when chosen', async () => {
        const wrapper = mount(InstanceDetailDrawer, {
            props: { instance: BASE_INSTANCE, tab: 'settings' },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        const valInput = wrapper.find('input[aria-label="Environment variable value"]');
        await valInput.setValue('2');

        await wrapper.find('button[aria-label="Close details"]').trigger('click');
        expect(wrapper.emitted('close')).toBeFalsy();
        expect(wrapper.find('dialog.modal').classes()).toContain('modal-open');

        const discardBtn = wrapper.findAll('dialog.modal button').find((b) => b.text().includes('Discard Changes'));
        await discardBtn.trigger('click');

        expect(wrapper.emitted('close')).toBeTruthy();
        expect(wrapper.emitted('update')).toBeFalsy();
    });

    it('saves and switches tab when Save & Continue is clicked with dirty settings', async () => {
        const wrapper = mount(InstanceDetailDrawer, {
            props: { instance: BASE_INSTANCE, tab: 'settings' },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        const valInput = wrapper.find('input[aria-label="Environment variable value"]');
        await valInput.setValue('updated-val');

        const logsTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('Logs'));
        await logsTab.trigger('click');

        expect(wrapper.emitted('update:tab')).toBeFalsy();
        expect(wrapper.find('dialog.modal').classes()).toContain('modal-open');

        const saveBtn = wrapper.findAll('dialog.modal button').find((b) => b.text().includes('Save & Continue'));
        await saveBtn.trigger('click');

        expect(wrapper.emitted('update')).toBeTruthy();
        expect(wrapper.emitted('update')[0]).toEqual([
            'app1',
            {
                versionMode: 'latest',
                pinnedVersion: '',
                autostart: true,
                envVars: { EXISTING: 'updated-val' },
            },
        ]);
        expect(wrapper.emitted('update:tab')).toEqual([['logs']]);
    });

    it('prompts when closing with unsaved domains changes and saves to NPM on Save & Continue', async () => {
        vi.spyOn(hostApi, 'getNpmConfig').mockResolvedValue({
            configured: true,
            forwardHost: 'pocket-host',
        });
        vi.spyOn(hostApi, 'listNpmProxyHosts').mockResolvedValue({
            proxyHosts: [
                {
                    id: 10,
                    domain_names: ['old.example.com'],
                    forward_host: 'pocket-host',
                    forward_port: 18001,
                    certificate_id: 0,
                },
            ],
            certificates: [],
        });
        const updateSpy = vi.spyOn(hostApi, 'updateNpmProxyHost').mockResolvedValue({
            proxyHost: { id: 10, domain_names: ['new.example.com'], forward_host: 'pocket-host', forward_port: 18001 },
        });

        const wrapper = mount(InstanceDetailDrawer, {
            props: { instance: { ...BASE_INSTANCE, npmProxyHostId: 10 }, tab: 'domains' },
            global: { stubs: { 'router-link': true } },
        });
        await flushPromises();

        await wrapper.find('input[aria-label="Subdomain"]').setValue('new');
        await wrapper.find('button[aria-label="Close details"]').trigger('click');

        expect(wrapper.emitted('close')).toBeFalsy();
        expect(wrapper.find('dialog.modal').classes()).toContain('modal-open');

        const saveBtn = wrapper.findAll('dialog.modal button').find((b) => b.text().includes('Save & Continue'));
        await saveBtn.trigger('click');
        await flushPromises();

        expect(updateSpy).toHaveBeenCalled();
        expect(wrapper.emitted('close')).toBeTruthy();
    });
});
