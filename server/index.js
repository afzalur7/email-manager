/**
 * Email Manager — entry point.
 *
 *   npm start        start the app on http://127.0.0.1:4310
 *
 * Campaigns are sent from this process. Keep it running (see README.md for
 * running it in the background); if it stops, a running campaign continues
 * where it left off the next time the app is started.
 */
import { loadConfig } from './config.js';
import { startServices } from './services/bootstrap.js';

const config = loadConfig();
const services = await startServices(config);

// Shown as "localhost", not 127.0.0.1: it is the address Google and Microsoft send the browser back to after a sign-in.
const url = config.publicOrigin;
const server = services.express.listen(config.port, config.host, () => {
    console.log('');
    console.log('  Email Manager is running.');
    console.log(`  Open ${url} in your browser.`);
    if (!services.canSend) console.log('  (another copy is already running; this one will not send)');
    console.log('  Press Ctrl+C to stop.');
    console.log('');
});

server.on('error', async (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`\n  Port ${config.port} is already in use, so Email Manager is probably already running.`);
        console.error(`  Open ${url} in your browser. To restart it, stop the other copy first (Ctrl+C in its terminal).\n`);
    } else {
        console.error(`\n  Email Manager could not start: ${err.message}\n`);
    }
    await services.close();
    process.exit(1);
});

let stopping = false;
async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log('\nStopping. The email being sent now will finish first…');
    server.close();
    await services.close();
    console.log('Stopped. Any running campaign continues where it left off next time.');
    process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
