import * as assert from 'assert';
import { parseKubeconfig, getActiveNamespace, setSkipTlsForContext, setSkipProxyForContext, proxyBypassEnv } from '../../kubeconfigParser';
import * as yaml from 'js-yaml';

const VALID_SINGLE = `
apiVersion: v1
kind: Config
current-context: dev-cluster
contexts:
- name: dev-cluster
  context:
    cluster: dev
    namespace: development
`;

const VALID_MULTI = `
apiVersion: v1
kind: Config
current-context: prod-cluster
contexts:
- name: dev-cluster
  context:
    cluster: dev
    namespace: development
- name: prod-cluster
  context:
    cluster: prod
    namespace: production
`;

const MISSING_NAMESPACE = `
apiVersion: v1
kind: Config
current-context: my-ctx
contexts:
- name: my-ctx
  context:
    cluster: my-cluster
`;

// Flow-style YAML: the old line-by-line state machine would fail on this;
// js-yaml handles it correctly.
const FLOW_STYLE = `
apiVersion: v1
kind: Config
current-context: flow-ctx
contexts:
- {name: flow-ctx, context: {cluster: flow-cluster, namespace: flow-ns}}
`;

suite('kubeconfigParser', () => {
    test('proxy bypass targets the selected cluster and restores its explicit proxy', () => {
        const config = `${VALID_MULTI}\nclusters:\n- name: dev\n  cluster:\n    server: https://dev.example:6443\n    proxy-url: http://proxy.example:3128\n- name: prod\n  cluster:\n    server: https://prod.example\n    proxy-url: http://prod-proxy:3128\n`;
        const bypass = setSkipProxyForContext(config, 'dev-cluster', true);
        const doc = yaml.load(bypass) as any;
        assert.strictEqual(doc.clusters[0].cluster['proxy-url'], undefined);
        assert.strictEqual(doc.clusters[1].cluster['proxy-url'], 'http://prod-proxy:3128');
        assert.strictEqual(parseKubeconfig(bypass).contexts[0].skipProxy, true);
        assert.deepStrictEqual(proxyBypassEnv(bypass, 'dev-cluster', { NO_PROXY: 'localhost', no_proxy: 'internal' }), {
            NO_PROXY: 'localhost,dev.example', no_proxy: 'internal,dev.example',
        });
        assert.deepStrictEqual(proxyBypassEnv(bypass, 'prod-cluster', {}), {});
        const restored = yaml.load(setSkipProxyForContext(bypass, 'dev-cluster', false)) as any;
        assert.strictEqual(restored.clusters[0].cluster['proxy-url'], 'http://proxy.example:3128');
        assert.strictEqual(parseKubeconfig(setSkipProxyForContext(bypass, 'dev-cluster', false)).contexts[0].skipProxy, false);
    });

    test('proxy bypass rejects invalid servers and conflicting proxy changes', () => {
        const invalid = `${VALID_SINGLE}\nclusters:\n- name: dev\n  cluster: {server: invalid}\n`;
        assert.throws(() => setSkipProxyForContext(invalid, 'dev-cluster', true));
        const config = `${VALID_SINGLE}\nclusters:\n- name: dev\n  cluster: {server: 'https://dev.example', proxy-url: 'http://proxy:3128'}\n`;
        const bypass = yaml.load(setSkipProxyForContext(config, 'dev-cluster', true)) as any;
        bypass.clusters[0].cluster['proxy-url'] = 'http://other:3128';
        const changed = yaml.dump(bypass);
        assert.throws(() => proxyBypassEnv(changed, 'dev-cluster', {}));
        assert.throws(() => setSkipProxyForContext(changed, 'dev-cluster', false));
    });
    test('TLS toggle affects only the selected cluster and restores its CA', () => {
        const config = `${VALID_MULTI}\nclusters:\n- name: dev\n  cluster:\n    server: https://dev\n    certificate-authority-data: Y2E=\n- name: prod\n  cluster:\n    server: https://prod\n    certificate-authority: /ca.pem\n`;
        const insecure = setSkipTlsForContext(config, 'dev-cluster', true);
        const doc = yaml.load(insecure) as any;
        assert.strictEqual(doc.clusters[0].cluster['insecure-skip-tls-verify'], true);
        assert.strictEqual(doc.clusters[0].cluster['certificate-authority-data'], undefined);
        assert.strictEqual(doc.clusters[1].cluster['certificate-authority'], '/ca.pem');
        assert.strictEqual(parseKubeconfig(insecure).contexts[0].skipTlsVerify, true);
        const restored = yaml.load(setSkipTlsForContext(insecure, 'dev-cluster', false)) as any;
        assert.strictEqual(restored.clusters[0].cluster['certificate-authority-data'], 'Y2E=');
        assert.strictEqual(restored.clusters[0].cluster['insecure-skip-tls-verify'], undefined);
    });

    test('TLS toggle rejects an unknown context', () => {
        assert.throws(() => setSkipTlsForContext(VALID_MULTI, 'missing', true));
    });
    test('empty input returns valid:false with English error', () => {
        const r = parseKubeconfig('   ');
        assert.strictEqual(r.valid, false);
        assert.strictEqual(r.error, 'Empty content');
        assert.deepStrictEqual(r.contexts, []);
        assert.strictEqual(r.currentContext, '');
    });

    test('missing apiVersion returns valid:false', () => {
        const r = parseKubeconfig('kind: Config\ncurrent-context: x\n');
        assert.strictEqual(r.valid, false);
        assert.ok(r.error?.includes('apiVersion'));
    });

    test('missing kind Config returns valid:false', () => {
        const r = parseKubeconfig('apiVersion: v1\nkind: List\n');
        assert.strictEqual(r.valid, false);
        assert.ok(r.error?.includes('kind'));
    });

    test('valid single-context kubeconfig', () => {
        const r = parseKubeconfig(VALID_SINGLE);
        assert.strictEqual(r.valid, true);
        assert.strictEqual(r.contexts.length, 1);
        assert.strictEqual(r.contexts[0].name, 'dev-cluster');
        assert.strictEqual(r.contexts[0].cluster, 'dev');
        assert.strictEqual(r.contexts[0].namespace, 'development');
        assert.strictEqual(r.currentContext, 'dev-cluster');
    });

    test('valid multi-context kubeconfig selects current-context', () => {
        const r = parseKubeconfig(VALID_MULTI);
        assert.strictEqual(r.valid, true);
        assert.strictEqual(r.contexts.length, 2);
        assert.strictEqual(r.currentContext, 'prod-cluster');
        const ns = getActiveNamespace(r);
        assert.strictEqual(ns, 'production');
    });

    test('missing namespace defaults to "default"', () => {
        const r = parseKubeconfig(MISSING_NAMESPACE);
        assert.strictEqual(r.valid, true);
        assert.strictEqual(r.contexts[0].namespace, 'default');
    });

    test('getActiveNamespace falls back to first context when current-context not found', () => {
        const r = parseKubeconfig(VALID_MULTI);
        // Override currentContext to something nonexistent
        const patched = { ...r, currentContext: 'nonexistent' };
        const ns = getActiveNamespace(patched);
        assert.strictEqual(ns, 'development'); // first context
    });

    test('getActiveNamespace returns "default" for invalid parse result', () => {
        const r = parseKubeconfig('');
        assert.strictEqual(getActiveNamespace(r), 'default');
    });

    test('malformed YAML returns valid:false with Invalid YAML error', () => {
        const r = parseKubeconfig('key: [unclosed bracket\nanother: value\n');
        assert.strictEqual(r.valid, false);
        assert.ok(r.error?.startsWith('Invalid YAML'));
    });

    test('flow-style YAML (proves js-yaml upgrade over old parser)', () => {
        const r = parseKubeconfig(FLOW_STYLE);
        assert.strictEqual(r.valid, true);
        assert.strictEqual(r.contexts.length, 1);
        assert.strictEqual(r.contexts[0].name, 'flow-ctx');
        assert.strictEqual(r.contexts[0].cluster, 'flow-cluster');
        assert.strictEqual(r.contexts[0].namespace, 'flow-ns');
        assert.strictEqual(getActiveNamespace(r), 'flow-ns');
    });
});
