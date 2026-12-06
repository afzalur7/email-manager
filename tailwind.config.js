/** @type {import('tailwindcss').Config} */
// Paths are relative to the project folder, where the build runs; the page source is in web/.
export default {
    content: ['./web/index.html', './web/src/**/*.{js,jsx}'],
    theme: {
        extend: {
            fontFamily: {
                sans: ['ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'Arial', '"Noto Sans"', 'sans-serif'],
                mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', '"Liberation Mono"', 'monospace'],
            },
            boxShadow: {
                card: '0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.06)',
                pop: '0 12px 32px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(15, 23, 42, 0.08)',
            },
            keyframes: {
                'fade-in': { from: { opacity: 0, transform: 'translateY(4px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
                'pulse-dot': { '0%, 100%': { opacity: 1 }, '50%': { opacity: 0.35 } },
            },
            animation: {
                'fade-in': 'fade-in 0.18s ease-out',
                'pulse-dot': 'pulse-dot 1.4s ease-in-out infinite',
            },
        },
    },
    plugins: [],
};
