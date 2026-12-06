import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POSTGRES_SOCKET_DIR = '/var/run/postgresql';

function toInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Build the runtime configuration.
 *
 * `env` is injectable so the tests can point the app at other databases and
 * at local fake Google / Microsoft endpoints without touching the real `.env`.
 * When it is omitted the project's `.env` file is loaded first.
 */
export function loadConfig(env = process.env) {
  if (env === process.env) dotenv.config({ path: path.join(root, '.env') });

  const hasLocalSocket = fs.existsSync(path.join(POSTGRES_SOCKET_DIR, '.s.PGSQL.5432'));

  return {
    root,
    dataDir: env.DATA_DIR || path.join(root, 'data'),
    host: env.HOST || '127.0.0.1',
    port: toInt(env.PORT, 4310),

    // The database holding the people: candidates, contacts and schools. It is
    // a local database in its own right. This app reads three tables in it and
    // writes nothing, and nothing syncs it with any other system.
    peopleDatabase: env.PEOPLE_DB || 'crm_mirror',
    appDatabase: env.APP_DB || 'email_manager',

    // The address this app is used at in the browser. Google and Microsoft
    // send the browser back here after a sign-in, so it has to be the address
    // registered for their apps: "localhost", not the 127.0.0.1 form.
    publicOrigin: (env.PUBLIC_ORIGIN || `http://localhost:${toInt(env.PORT, 4310)}`).replace(/\/$/, ''),

    // Where the counting image and the links inside sent emails point back at.
    // Deliberately separate from publicOrigin (whose address is registered with
    // Google and Microsoft and must not change): a public address here turns
    // tracking on, an empty or local one leaves emails unchanged.
    trackingOrigin: (env.TRACKING_ORIGIN || '').replace(/\/$/, ''),

    pg: {
      // Through the local socket the server authenticates us as the OS user,
      // which needs no password. Anything else falls back to TCP.
      host: env.PGHOST || (hasLocalSocket ? POSTGRES_SOCKET_DIR : '127.0.0.1'),
      port: toInt(env.PGPORT, 5432),
      user: env.PGUSER || os.userInfo().username,
      password: env.PGPASSWORD || undefined,
      connectionTimeoutMillis: 5000,
    },

    // This app's own Google and Microsoft sign-in apps. Inboxes sign in through
    // them, and the lasting sign-ins they issue work with no other app.
    google: {
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
      authorizeUrl: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      userinfoUrl: env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
      apiBase: (env.GOOGLE_API_BASE || 'https://gmail.googleapis.com').replace(/\/$/, ''),
      // Send mail, read the address of the account that signed in, and read
      // bounce notices so refused addresses can be blocked. Nothing more.
      scopes: [
          'https://www.googleapis.com/auth/gmail.send',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/gmail.readonly',
      ],
    },
    microsoft: {
      clientId: env.MICROSOFT_CLIENT_ID || '',
      clientSecret: env.MICROSOFT_CLIENT_SECRET || '',
      tenant: env.MICROSOFT_TENANT_ID || 'common',
      authBase: (env.MICROSOFT_AUTH_BASE || 'https://login.microsoftonline.com').replace(/\/$/, ''),
      graphBase: (env.GRAPH_API_BASE || 'https://graph.microsoft.com').replace(/\/$/, ''),
      // Send mail, read the signed-in account's own address, keep the sign-in,
      // and read bounce notices so refused addresses can be blocked.
      scopes: [
          'https://graph.microsoft.com/Mail.Send',
          'https://graph.microsoft.com/User.Read',
          'https://graph.microsoft.com/Mail.Read',
          'offline_access',
          'openid',
          'profile',
      ],
    },

    // Extra host names the app may answer to, for when it is deliberately
    // opened to a network. The app has no login screen.
    allowedHosts: (env.ALLOWED_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean),

    // Tests send to a plain local SMTP sink. Real accounts always use TLS.
    smtpAllowPlaintext: env.SMTP_ALLOW_PLAINTEXT === '1',

    // How often the inboxes are looked at for bounce notices, in minutes.
    // 0 turns the bounce scanner off.
    bounceScanMs: toInt(env.BOUNCE_SCAN_MINUTES, 10) * 60 * 1000,
  };
}

export { root as projectRoot };
