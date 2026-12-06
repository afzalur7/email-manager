import dns from 'node:dns';

/**
 * Check that a recipient's domain actually has a mail server, before spending
 * one of the sender's daily emails on it.
 *
 * One failed lookup is not proof that a domain is dead: a flaky resolver has
 * been known to make perfectly good school districts look unreachable. So a
 * "no mail server" answer has to be confirmed by a second lookup, and anything
 * that is not a clear "no such domain" counts as "unknown" — the email is sent
 * and the provider decides.
 */
export function createMxChecker({
    resolveMx = (domain) => dns.promises.resolveMx(domain),
    timeoutMs = 5000,
    confirmDelayMs = 1500,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    okTtlMs = 6 * 3600 * 1000,
    noMxTtlMs = 60 * 60 * 1000,
} = {}) {
    const cache = new Map();

    const lookup = async (domain) => {
        let timer;
        try {
            const timeout = new Promise((_, reject) => {
                timer = setTimeout(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'TIMEOUT' })), timeoutMs);
            });
            const records = await Promise.race([resolveMx(domain), timeout]);
            return records && records.length > 0 ? 'ok' : 'no-mx';
        } catch (err) {
            return err.code === 'ENOTFOUND' || err.code === 'ENODATA' ? 'no-mx' : 'unknown';
        } finally {
            clearTimeout(timer);
        }
    };

    return {
        /**
         * @param {string} domain
         * @returns {Promise<'ok' | 'no-mx' | 'unknown'>}
         */
        async check(domain) {
            const key = String(domain).toLowerCase();
            const hit = cache.get(key);
            if (hit && Date.now() - hit.at < (hit.result === 'no-mx' ? noMxTtlMs : okTtlMs)) {
                return hit.result;
            }

            let result = await lookup(key);
            if (result === 'no-mx') {
                await sleep(confirmDelayMs);
                result = await lookup(key);
            }

            cache.set(key, { result, at: Date.now() });
            return result;
        },
    };
}
