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

    it('loads maxCrashRetries and crashRetryResetMinutes and saves updated values via hostApi', async () => {
        vi.spyOn(hostApi, 'getSettings').mockResolvedValue({
            settings: { maxCrashRetries: 4, crashRetryResetMinutes: 30 },
        });
        const saveSpy = vi.spyOn(hostApi, 'saveSettings').mockResolvedValue({
            settings: { maxCrashRetries: 5, crashRetryResetMinutes: 60 },
            supervisorSynced: true,
        });

        const wrapper = mount(SettingsView);
        await flushPromises();

        const input = wrapper.find('#max-crash-retries-input');
        const resetInput = wrapper.find('#crash-retry-reset-minutes-input');
        expect(Number(input.element.value)).toBe(4);
        expect(Number(resetInput.element.value)).toBe(30);

        const presetFive = wrapper.findAll('button[type="button"]').find((b) => b.text().trim() === '5');
        await presetFive.trigger('click');
        expect(Number(input.element.value)).toBe(5);

        const presetOneHour = wrapper.findAll('button[type="button"]').find((b) => b.text().trim() === '1h (60m)');
        await presetOneHour.trigger('click');
        expect(Number(resetInput.element.value)).toBe(60);

        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(saveSpy).toHaveBeenCalledWith({ maxCrashRetries: 5, crashRetryResetMinutes: 60 });
        expect(wrapper.text()).toContain('Saved global settings (max crash retries: 5, reset timer: 60m).');
    });

    it('rejects out-of-range retry counts and reset timers before calling API', async () => {
        vi.spyOn(hostApi, 'getSettings').mockResolvedValue({
            settings: { maxCrashRetries: 3, crashRetryResetMinutes: 0 },
        });
        const saveSpy = vi.spyOn(hostApi, 'saveSettings');

        const wrapper = mount(SettingsView);
        await flushPromises();

        await wrapper.find('#max-crash-retries-input').setValue(-1);
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(saveSpy).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain('whole number between 0 and 100');

        await wrapper.find('#max-crash-retries-input').setValue(3);
        await wrapper.find('#crash-retry-reset-minutes-input').setValue(20000);
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(saveSpy).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain('whole number of minutes between 0 and 10080');
    });
});
