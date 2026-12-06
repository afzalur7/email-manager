/**
 * Putting tracking into an email, and reading it back out of the addresses a
 * mail program asks for afterwards.
 *
 * Every link is routed through this app, so a click is counted on the way to
 * the real page, and a small transparent image is added whose loading tells us
 * the mail was opened. Each email carries its recipient's random token, so the
 * addresses cannot be guessed for anyone else.
 */

/**
 * Whether an origin can carry tracking: it has to be a web address the public
 * can reach. A local one would put dead links into people's email, so there
 * tracking stays off and the mail goes out unchanged.
 */
export function trackingWorks(origin) {
    try {
        const url = new URL(String(origin));
        if (!/^https?:$/.test(url.protocol)) return false;
        return !['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
    } catch {
        return false;
    }
}

/** The address of the counting image for one recipient. */
export function pixelUrl(origin, token) {
    return `${origin}/t/${token}.gif`;
}

/** The address that counts a click and then goes on to the real page. */
export function clickUrl(origin, token, target) {
    return `${origin}/c/${token}?u=${Buffer.from(target, 'utf8').toString('base64url')}`;
}

/** What a click address was meant to lead to, or null when it cannot be told. */
export function decodeTarget(value) {
    if (!value) return null;
    try {
        const url = new URL(Buffer.from(String(value), 'base64url').toString('utf8'));
        return /^https?:$/.test(url.protocol) ? url.toString() : null;
    } catch {
        return null;
    }
}

/**
 * The email, with tracking in it. Links to pages are counted as they are
 * followed; links to write mail or call, anchors within the page, and
 * addresses this app itself produced are left as they are.
 */
export function addTracking(html, { origin, token }) {
    const source = String(html);
    const rewritten = source.replace(
        /(<a\b[^>]*?\bhref=)("([^"]*)"|'([^']*)')/gi,
        (match, lead, _quoted, doubleQuoted, singleQuoted) => {
            const href = doubleQuoted ?? singleQuoted ?? '';
            if (!/^https?:\/\//i.test(href) || href.startsWith(`${origin}/c/`)) return match;
            // In HTML an "&" inside an address is written "&amp;": the link
            // has to carry the real character, or the page after it comes out wrong.
            const target = href.replace(/&amp;/g, '&');
            return `${lead}"${clickUrl(origin, token, target)}"`;
        },
    );

    // Counting the same mail twice is worse than not counting it at all.
    if (source.includes(`src="${pixelUrl(origin, token)}"`)) return rewritten;
    const pixel = `<img src="${pixelUrl(origin, token)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;outline:none;text-decoration:none;" />`;
    return /<\/body>/i.test(rewritten) ? rewritten.replace(/<\/body>/i, `${pixel}</body>`) : rewritten + pixel;
}
