import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import InstanceDetailDrawer from '../../src/components/InstanceDetailDrawer.vue';
import { mergeEnvRows, parseEnvText } from '../../src/utils/envParser';
import { hostApi } from '../../src/services/hostApi';

const SAMPLE_ENV = `
DATA_DIR=./data
PORT=8080
CONTROL_PORT=8090
SUPERVISOR_PORT=8091
SFTP_ENABLED=true
SFTP_PORT=2222
SFTP_USER=
SFTP_PASS=
INSTANCE_PORT_START=18000
ROUTING_MODE=port
BASE_DOMAIN=
PUBLIC_HOST=
ADMIN_EMAIL=admin@pockethost.local
ADMIN_PASSWORD=changeme123456
GITHUB_TOKEN=
AUTO_UPDATE_INTERVAL_HOURS=6
NPM_URL=
NPM_IDENTITY=
NPM_SECRET=
NPM_FORWARD_HOST=
`;

describe('envParser', () => {
    it('parses .env file contents including empty values, comments, quotes, and export prefix', () => {
        const parsed = parseEnvText(`
# Comment line
export PORT=8080
QUOTED="hello world"
SINGLE='literal=val'
EMPTY_KEY=
`);
        expect(parsed).toEqual([
            { key: 'PORT', value: '8080' },
            { key: 'QUOTED', value: 'hello world' },
            { key: 'SINGLE', value: 'literal=val' },
            { key: 'EMPTY_KEY', value: '' },
        ]);
    });

    it('merges parsed entries into existing rows and replaces empty placeholder row', () => {
        const merged = mergeEnvRows(
            [
                { key: 'PORT', value: '3000' },
                { key: '', value: '' },
            ],
            [
                { key: 'PORT', value: '8080' },
                { key: 'DATA_DIR', value: './data' },
            ],
            1
        );
        expect(merged).toEqual([
            { key: 'PORT', value: '8080' },
            { key: 'DATA_DIR', value: './data' },
        ]);
    });
});

describe('InstanceDetailDrawer .env paste support', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
        vi.spyOn(hostApi, 'openLogStream').mockReturnValue(() => {});
    });

    it('populates env rows when pasting .env contents into the Paste .env textarea', async () => {
        const wrapper = mount(InstanceDetailDrawer, {
            props: {
                instance: {
                    slug: 'app1',
                    name: 'App One',
                    port: 18001,
                    versionMode: 'latest',
                    autostart: true,
                    envVars: { EXISTING_KEY: 'keep-me' },
                },
                versions: [],
                latestVersion: '0.39.6',
            },
            global: {
                stubs: { 'router-link': true },
            },
        });
        await flushPromises();

        const pasteToggle = wrapper.findAll('button').find((b) => b.text().includes('Paste .env'));
        expect(pasteToggle).toBeTruthy();
        await pasteToggle.trigger('click');

        const textarea = wrapper.find('textarea[aria-label="Paste .env contents"]');
        expect(textarea.exists()).toBe(true);

        await textarea.trigger('paste', {
            clipboardData: {
                getData: () => SAMPLE_ENV,
            },
        });
        await flushPromises();

        const keyInputs = wrapper.findAll('input[aria-label="Environment variable name"]');
        const valInputs = wrapper.findAll('input[aria-label="Environment variable value"]');

        expect(keyInputs.length).toBe(21);
        expect(keyInputs[0].element.value).toBe('EXISTING_KEY');
        expect(valInputs[0].element.value).toBe('keep-me');
        expect(keyInputs[1].element.value).toBe('DATA_DIR');
        expect(valInputs[1].element.value).toBe('./data');
        expect(keyInputs[7].element.value).toBe('SFTP_USER');
        expect(valInputs[7].element.value).toBe('');
        expect(keyInputs[20].element.value).toBe('NPM_FORWARD_HOST');
        expect(valInputs[20].element.value).toBe('');
    });

    it('populates env rows when pasting .env contents directly into a KEY_NAME input', async () => {
        const wrapper = mount(InstanceDetailDrawer, {
            props: {
                instance: {
                    slug: 'app1',
                    name: 'App One',
                    port: 18001,
                    versionMode: 'latest',
                    autostart: true,
                    envVars: {},
                },
                versions: [],
                latestVersion: '0.39.6',
            },
            global: {
                stubs: { 'router-link': true },
            },
        });
        await flushPromises();

        const addBtn = wrapper.findAll('button').find((b) => b.text().includes('+ Add Variable'));
        await addBtn.trigger('click');

        const keyInput = wrapper.find('input[aria-label="Environment variable name"]');
        await keyInput.trigger('paste', {
            clipboardData: {
                getData: () => 'DATA_DIR=./data\nPORT=8080\nSFTP_USER=',
            },
        });
        await flushPromises();

        const keyInputs = wrapper.findAll('input[aria-label="Environment variable name"]');
        const valInputs = wrapper.findAll('input[aria-label="Environment variable value"]');

        expect(keyInputs.map((i) => i.element.value)).toEqual(['DATA_DIR', 'PORT', 'SFTP_USER']);
        expect(valInputs.map((i) => i.element.value)).toEqual(['./data', '8080', '']);
    });
});
