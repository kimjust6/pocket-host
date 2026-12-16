import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useConfigStore } from '../../src/stores/config';
import { useHostStore } from '../../src/stores/host';
import { hostApi } from '../../src/services/hostApi';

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
});
