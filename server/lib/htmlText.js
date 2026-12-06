/**
 * A plain-text version of an HTML email body, sent alongside the HTML.
 *
 * Mail clients that cannot show HTML fall back to it, and mail providers
 * treat an email that offers both as more ordinary than one that is HTML only.
 */
export function htmlToText(html) {
    return String(html || '')
        .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li[^>]*>/gi, '\u2022 ')
        .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, '\n')
        // Keep where a link leads: the address is the part plain text cannot show.
        .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_match, url, text) => `${text} (${url})`)
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0?39;/g, "'")
        .split('\n')
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
