import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { hostApi } from '../../src/services/hostApi';
import SettingsView from '../../src/views/SettingsView.vue';

describe('SettingsView global crash retry configuration', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
    });

    it('loads maxCrashRetries and saves updated value via hostApi', async () => {
        vi.spyOn(hostApi, 'getSettings').mockResolvedValue({
            settings: { maxCrashRetries: 4 },
        });
        const saveSpy = vi.spyOn(hostApi, 'saveSettings').mockResolvedValue({
            settings: { maxCrashRetries: 5 },
            supervisorSynced: true,
        });

        const wrapper = mount(SettingsView);
        await flushPromises();

        const input = wrapper.find('#max-crash-retries-input');
        expect(Number(input.element.value)).toBe(4);

        const presetFive = wrapper.findAll('button[type="button"]').find((b) => b.text().trim() === '5');
        await presetFive.trigger('click');
        expect(Number(input.element.value)).toBe(5);

        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(saveSpy).toHaveBeenCalledWith({ maxCrashRetries: 5 });
        expect(wrapper.text()).toContain('Saved global settings (max crash retries: 5).');
    });

    it('rejects out-of-range retry counts before calling API', async () => {
        vi.spyOn(hostApi, 'getSettings').mockResolvedValue({
            settings: { maxCrashRetries: 3 },
        });
        const saveSpy = vi.spyOn(hostApi, 'saveSettings');

        const wrapper = mount(SettingsView);
        await flushPromises();

        await wrapper.find('#max-crash-retries-input').setValue(-1);
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(saveSpy).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain('whole number between 0 and 100');
    });
});
