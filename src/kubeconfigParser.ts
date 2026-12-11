import * as jsYaml from 'js-yaml';
import { t } from './i18n';

export interface KubeconfigContext {
    name: string;
    cluster: string;
    namespace: string;
    skipTlsVerify: boolean;
    skipProxy: boolean;
}

export interface ParseResult {
    valid: boolean;
    error?: string;
    contexts: KubeconfigContext[];
    currentContext: string;
}

/**
 * Parses a kubeconfig YAML string using js-yaml.
 * Handles standard single- and multi-context kubeconfig files.
 */
export function parseKubeconfig(yaml: string): ParseResult {
    if (!yaml.trim()) {
        return { valid: false, error: t('Empty content'), contexts: [], currentContext: '' };
    }

    let doc: unknown;
    try {
        doc = jsYaml.load(yaml);
    } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        return { valid: false, error: t('Invalid YAML: {0}', msg), contexts: [], currentContext: '' };
    }

    if (typeof doc !== 'object' || doc === null) {
        return { valid: false, error: t('Invalid YAML: not an object'), contexts: [], currentContext: '' };
    }

    const root = doc as Record<string, unknown>;

    if (!('apiVersion' in root)) {
        return { valid: false, error: t('"apiVersion" missing — not a valid kubeconfig'), contexts: [], currentContext: '' };
    }
    if (root['kind'] !== 'Config') {
        return { valid: false, error: t('"kind: Config" missing — not a valid kubeconfig'), contexts: [], currentContext: '' };
    }

    const currentContext = typeof root['current-context'] === 'string' ? root['current-context'] : '';

    const rawContexts = Array.isArray(root['contexts']) ? root['contexts'] : [];
    const rawClusters = Array.isArray(root['clusters']) ? root['clusters'] : [];
    const contexts: KubeconfigContext[] = rawContexts
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map(item => {
            const name = typeof item['name'] === 'string' ? item['name'] : '';
            const ctx = (typeof item['context'] === 'object' && item['context'] !== null)
                ? item['context'] as Record<string, unknown>
                : {};
            const cluster = typeof ctx['cluster'] === 'string' ? ctx['cluster'] : '';
            const namespace = typeof ctx['namespace'] === 'string' && ctx['namespace']
                ? ctx['namespace']
                : 'default';
            const entry = rawClusters.find((c: any) => c?.name === cluster);
            const skipTlsVerify = entry?.cluster?.['insecure-skip-tls-verify'] === true;
            const skipProxy = entry?.cluster?.extensions?.some((e: any) => e?.name === PROXY_BYPASS_EXTENSION) === true;
            return { name, cluster, namespace, skipTlsVerify, skipProxy };
        })
        .filter(c => c.name !== '');

    return { valid: true, contexts, currentContext };
}

const PROXY_BYPASS_EXTENSION = 'kubectl-control-proxy-bypass';

function clusterForContext(root: any, contextName?: string): any {
    if (!root || typeof root !== 'object' || root.kind !== 'Config') { throw new Error('Invalid kubeconfig'); }
    const contexts = Array.isArray(root.contexts) ? root.contexts : [];
    const context = contexts.find((c: any) => c?.name === (contextName || root['current-context']));
    const clusters = Array.isArray(root.clusters) ? root.clusters : [];
    const cluster = clusters.find((c: any) => c?.name === context?.context?.cluster)?.cluster;
    if (!cluster || typeof cluster !== 'object') { throw new Error('Selected context or cluster not found'); }
    return cluster;
}

/** Store the choice with the cluster and preserve an explicit proxy-url for restoration. */
export function setSkipProxyForContext(yaml: string, contextName: string | undefined, enabled: boolean): string {
    const root = jsYaml.load(yaml);
    const cluster = clusterForContext(root, contextName);
    const extensions = Array.isArray(cluster.extensions) ? cluster.extensions : [];
    const marker = extensions.find((e: any) => e?.name === PROXY_BYPASS_EXTENSION);
    if (enabled && !marker) {
        // Validate now so a saved bypass never silently falls back to a proxy.
        if (!new URL(cluster.server).hostname) { throw new Error('Invalid cluster server URL'); }
        const proxyUrl = cluster['proxy-url'];
        extensions.push({ name: PROXY_BYPASS_EXTENSION, extension: proxyUrl === undefined ? {} : { 'proxy-url': proxyUrl } });
        cluster.extensions = extensions;
        delete cluster['proxy-url'];
    } else if (!enabled && marker) {
        const saved = marker.extension?.['proxy-url'];
        if (saved !== undefined && cluster['proxy-url'] !== undefined && cluster['proxy-url'] !== saved) {
            throw new Error('Proxy settings conflict with the saved proxy URL');
        }
        if (saved !== undefined) { cluster['proxy-url'] = saved; }
        cluster.extensions = extensions.filter((e: any) => e?.name !== PROXY_BYPASS_EXTENSION);
        if (!cluster.extensions.length) { delete cluster.extensions; }
    }
    return jsYaml.dump(root, { noRefs: true, lineWidth: -1 });
}

/** Environment overrides for the selected cluster; preserve existing exclusions. */
export function proxyBypassEnv(yaml: string, contextName?: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
    let cluster: any;
    try { cluster = clusterForContext(jsYaml.load(yaml), contextName); } catch { return {}; }
    if (!Array.isArray(cluster.extensions) || !cluster.extensions.some((e: any) => e?.name === PROXY_BYPASS_EXTENSION)) { return {}; }
    if (cluster['proxy-url']) { throw new Error('Proxy bypass conflicts with the configured proxy URL'); }
    const host = new URL(cluster.server).hostname.replace(/^\[|\]$/g, '');
    if (!host) { throw new Error('Invalid cluster server URL'); }
    return {
        NO_PROXY: [env.NO_PROXY || env.no_proxy, host].filter(Boolean).join(','),
        no_proxy: [env.no_proxy || env.NO_PROXY, host].filter(Boolean).join(','),
    };
}

/** Returns the namespace for the active context, or 'default' */
export function getActiveNamespace(parsed: ParseResult): string {
    if (!parsed.valid || parsed.contexts.length === 0) { return 'default'; }
    const active = parsed.contexts.find(c => c.name === parsed.currentContext) ?? parsed.contexts[0];
    return active.namespace || 'default';
}

/** Enable insecure TLS for one context, preserving CA settings in a kubeconfig extension. */
export function setSkipTlsForContext(yaml: string, contextName: string | undefined, enabled: boolean): string {
    const root = jsYaml.load(yaml) as Record<string, unknown>;
    if (!root || typeof root !== 'object' || root.kind !== 'Config') { throw new Error('Invalid kubeconfig'); }
    const contexts = Array.isArray(root.contexts) ? root.contexts as Record<string, any>[] : [];
    const context = contexts.find(c => c.name === (contextName || root['current-context']));
    const clusterName = context?.context?.cluster;
    const clusters = Array.isArray(root.clusters) ? root.clusters as Record<string, any>[] : [];
    const cluster = clusters.find(c => c.name === clusterName)?.cluster;
    if (!cluster || typeof cluster !== 'object') { throw new Error('Selected context or cluster not found'); }
    const ca = cluster['certificate-authority'];
    const caData = cluster['certificate-authority-data'];
    if (enabled && (ca !== undefined || caData !== undefined)) {
        const extensions = Array.isArray(cluster.extensions) ? cluster.extensions : [];
        const backupName = 'kubectl-control-tls-ca-backup';
        if (extensions.some((e: { name?: string }) => e.name === backupName)) {
            throw new Error('A CA backup already exists; restore it before changing TLS settings');
        }
        extensions.push({ name: backupName, extension: { ...(ca !== undefined && { 'certificate-authority': ca }), ...(caData !== undefined && { 'certificate-authority-data': caData }) } });
        cluster.extensions = extensions;
        delete cluster['certificate-authority'];
        delete cluster['certificate-authority-data'];
    }
    if (enabled) {
        cluster['insecure-skip-tls-verify'] = true;
    } else {
        delete cluster['insecure-skip-tls-verify'];
        const extensions = Array.isArray(cluster.extensions) ? cluster.extensions : [];
        const backup = extensions.find((e: { name?: string }) => e.name === 'kubectl-control-tls-ca-backup');
        if (backup?.extension && typeof backup.extension === 'object') {
            for (const key of ['certificate-authority', 'certificate-authority-data']) {
                if (backup.extension[key] !== undefined && cluster[key] !== undefined && cluster[key] !== backup.extension[key]) {
                    throw new Error('CA settings conflict with the saved backup');
                }
                if (backup.extension[key] !== undefined && cluster[key] === undefined) { cluster[key] = backup.extension[key]; }
            }
            cluster.extensions = extensions.filter((e: { name?: string }) => e.name !== 'kubectl-control-tls-ca-backup');
            if (!cluster.extensions.length) { delete cluster.extensions; }
        }
    }
    return jsYaml.dump(root, { noRefs: true, lineWidth: -1 });
}
