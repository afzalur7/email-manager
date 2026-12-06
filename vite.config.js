import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    // The web interface lives in web/; the build goes to dist/, which the
    // Node server hands out.
    root: 'web',
    plugins: [react()],
    build: {
        outDir: '../dist',
        emptyOutDir: true,
        sourcemap: false,
    },
    server: {
        port: 5173,
        strictPort: true,
        // During development the page is served by Vite; the app's own API
        // keeps running on its port (npm run dev) and is reached through this proxy.
        proxy: {
            '/api': {
                target: 'http://127.0.0.1:4310',
                // Keep the page's own Host header so the server sees a request from the app itself.
                changeOrigin: false,
            },
        },
    },
});
