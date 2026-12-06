import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Encrypts sender credentials (OAuth refresh tokens, SMTP app passwords) before
 * they are stored in the database.
 *
 * The key lives in `data/secret.key`, generated on first use with owner-only
 * permissions. Losing the file only means signing in to each inbox again; it
 * is never written anywhere else.
 */
export function createVault(dataDir) {
  const keyPath = path.join(dataDir, 'secret.key');
  let key = null;

  function loadKey() {
    if (key) return;
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      key = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      key = crypto.randomBytes(32);
      fs.writeFileSync(keyPath, key.toString('hex'), { mode: 0o600, flag: 'wx' });
    }
    if (key.length !== 32) {
      throw new Error(`data/secret.key is not a valid key. Delete it and sign in to each inbox again.`);
    }
  }

  return {
    encrypt(value) {
      loadKey();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
    },

    decrypt(token) {
      if (!token) return null;
      loadKey();
      const [version, iv, tag, data] = String(token).split('.');
      if (version !== 'v1' || !iv || !tag || !data) {
        throw new Error('Stored credential is in an unrecognised format.');
      }
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        const plaintext = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]);
        return JSON.parse(plaintext.toString('utf8'));
      } catch {
        throw new Error(
            'A stored sign-in token or password cannot be read with data/secret.key. ' +
                'The key file was replaced after the inbox was saved: sign in to each inbox again.',
        );
      }
    },

    /** One-way fingerprint of a secret, for comparing two stored secrets without reading them. */
    hash(value) {
      return crypto.createHash('sha256').update(String(value)).digest('hex');
    },
  };
}
