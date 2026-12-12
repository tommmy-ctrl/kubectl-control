// @ts-check
'use strict';

const tseslint = require('@typescript-eslint/eslint-plugin');
const tsParser = require('@typescript-eslint/parser');

// Keep the plugin defaults for identifiers. Some property names are data
// supplied by external formats and must retain their exact spelling.
/**
 * @param {string[]} files
 * @param {string} selector
 * @param {string} [names]
 * @returns {import('eslint').Linter.Config}
 */
function externalKeys(files, selector, names) {
    return {
        files,
        rules: {
            '@typescript-eslint/naming-convention': [
                'warn',
                ...(tseslint.rules['naming-convention'].defaultOptions ?? []),
                {
                    selector,
                    ...(names && { filter: { regex: '^(' + names + ')$', match: true } }),
                    format: null,
                },
            ],
        },
    };
}

/** @type {import('eslint').Linter.FlatConfig[]} */
module.exports = [
    {
        ignores: ['out/**', 'dist/**', '**/*.d.ts'],
    },
    {
        files: ['src/**/*.ts'],
        languageOptions: {
            parser: tsParser,
            parserOptions: {
                ecmaVersion: 6,
                sourceType: 'module',
            },
        },
        plugins: {
            '@typescript-eslint': tseslint,
        },
        rules: {
            '@typescript-eslint/naming-convention': 'warn',
            'curly': 'warn',
            'eqeqeq': 'warn',
            'no-throw-literal': 'warn',
            'semi': 'off',
        },
    },
    // The translation dictionary uses English source strings as keys.
    externalKeys(['src/i18n/translations.*.ts'], 'objectLiteralProperty'),
    externalKeys(['src/commands.ts', 'src/connectionsView.ts'], 'objectLiteralProperty',
        'Encrypted JSON|JSON|kubeconfig [(]yaml/json[)]'),
    externalKeys(['src/features/helmBrowser.ts'], 'typeProperty', 'app_version'),
    externalKeys(['src/gistSync.ts'], 'objectLiteralProperty',
        'Authorization|Accept|Content-Type|X-GitHub-Api-Version'),
    externalKeys(['src/setup.ts'], 'objectLiteralProperty', 'current-context'),
    externalKeys(['src/kubeconfigParser.ts', 'src/test/suite/kubeconfigParser.test.ts'], 'objectLiteralProperty',
        'proxy-url|certificate-authority(-data)?|NO_PROXY|no_proxy'),
    externalKeys(['src/features/portForward.ts', 'src/kubectlExec.ts'], 'objectLiteralProperty', 'KUBECONFIG'),
    externalKeys(['src/test/suite/mcp.test.ts'], 'objectLiteralProperty', 'ELECTRON_RUN_AS_NODE'),
];
