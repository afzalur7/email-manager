import reactHooks from 'eslint-plugin-react-hooks';

// One job: catch hooks called conditionally (which crashes a page at run
// time) and effect dependencies that drifted from what the effect reads.
export default [
    {
        files: ['web/src/**/*.{js,jsx}'],
        languageOptions: {
            parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } },
        },
        plugins: { 'react-hooks': reactHooks },
        rules: {
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'warn',
        },
    },
];
