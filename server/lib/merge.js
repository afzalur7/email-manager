/**
 * Fill `{{namespace.field}}` and `{{field}}` tags in a subject or HTML body.
 *
 * The tag rules are the same as in an earlier mailing app of the same author,
 * so a template written there renders here the way it did there. In
 * particular, candidate and contact fields are cross-mapped:
 * `{{contact.first_name}}` works for a candidate and
 * `{{candidate.first_name}}` works for a contact.
 */

import { cleanText } from './validate.js';

const tokenRe = /\{\{\s*([a-zA-Z0-9_]+)(?:\.([a-zA-Z0-9_]+))?\s*\}\}/g;
const wholeTokenRe = /^\{\{\s*([a-zA-Z0-9_]+)(?:\.([a-zA-Z0-9_]+))?\s*\}\}$/;

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Rich-text editors can split a tag across formatting elements
 * (`{{contact.</b>first_name}}`), which would stop it from matching. Re-join
 * any tag that contains markup.
 */
export function repairTokens(template) {
    if (!template) return template;
    return template.replace(/\{\{[^{}]*\}\}/g, (match) => {
        if (wholeTokenRe.test(match)) return match;
        const text = match.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ');
        return wholeTokenRe.test(text) ? text : match;
    });
}

/** The distinct tags a template uses, after repair. */
export function listTokens(template) {
    const found = new Set();
    for (const match of String(repairTokens(template) || '').matchAll(tokenRe)) {
        found.add(match[2] ? `${match[1]}.${match[2]}` : match[1]);
    }
    return [...found];
}

/** Everything a tag can draw on for one recipient. */
function buildBags(ctx, sender, options) {
    const bags = {};
    if (ctx?.candidate) bags.candidate = { ...ctx.candidate };
    if (ctx?.contact) bags.contact = { ...ctx.contact };
    if (ctx?.school) bags.school = { ...ctx.school };

    // A candidate answers to the common contact fields, and the other way round.
    if (ctx?.candidate) {
        const c = ctx.candidate;
        bags.contact = {
            first_name: c.first_name,
            last_name: c.last_name,
            email: c.email,
            secondary_email: c.secondary_email,
            mobile: c.mobile,
            work_phone: c.alternate_mobile || c.mobile,
            city: c.city,
            state_code: c.state_code,
            zip_code: c.zip_code,
            country: c.country,
            ...c,
            ...(bags.contact || {}),
        };
    }
    if (ctx?.contact) {
        const c = ctx.contact;
        bags.candidate = {
            first_name: c.first_name,
            last_name: c.last_name,
            email: c.email,
            secondary_email: c.secondary_email,
            mobile: c.mobile,
            alternate_mobile: c.work_phone || c.mobile,
            city: c.mailing_city || c.city,
            state_code: c.mailing_state_code || c.state_code,
            zip_code: c.mailing_zip || c.zip_code,
            country: c.mailing_country || c.country,
            ...c,
            ...(bags.candidate || {}),
        };
    }

    if (!bags.school?.school_name && ctx?.contact?.school_name) {
        bags.school = { ...(bags.school || {}), school_name: ctx.contact.school_name };
    }

    bags.sender = { name: sender?.name ?? '', email: sender?.email ?? '' };

    const now = new Date();
    const dateLocale = options?.dateLocale || 'en-US';
    bags.system = {
        today_date: now.toLocaleDateString(dateLocale, { timeZone: options?.timeZone }),
        current_year: now.toLocaleDateString(dateLocale, { timeZone: options?.timeZone, year: 'numeric' }),
    };
    return bags;
}

/** The raw value behind a tag, or undefined when this record has nothing for it. */
function tokenValue(first, second, bags) {
    // `{{contact.first_name}}` is namespace + field; `{{first_name}}` is a lone field.
    if (second) return bags[first]?.[second];
    const key = first;
    for (const bag of [bags.candidate, bags.contact, bags.school, bags.sender, bags.system]) {
        const value = bag?.[key];
        if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
}

/**
 * The tags that would come out empty for this recipient, i.e. fields this
 * record has no value for. Checked before merging, because a missing value
 * simply disappears when the email is rendered.
 */
export function unresolvedTokens(template, ctx, sender, options) {
    const bags = buildBags(ctx, sender, options);
    const missing = new Set();
    for (const match of String(repairTokens(template) || '').matchAll(tokenRe)) {
        const value = tokenValue(match[1], match[2], bags);
        if (value === undefined || value === null || value === '') {
            missing.add(match[2] ? `${match[1]}.${match[2]}` : match[1]);
        }
    }
    return [...missing];
}

/**
 * @param {string} template
 * @param {{candidate?: object, contact?: object, school?: object}} ctx
 * @param {{name?: string, email?: string}} [sender]
 * @param {{timeZone?: string, html?: boolean}} [options]  `html` escapes values for an HTML body; a subject line is plain text.
 */
export function mergeEmailTemplate(template, ctx, sender, options = {}) {
    const bags = buildBags(ctx, sender, options);
    // Only values inserted into HTML are escaped.
    const isHtml = options.html ?? /<[a-z][\s\S]*>/i.test(template);
    const stringify = (value) => {
        if (value === undefined || value === null) return '';
        const text = typeof value === 'boolean' ? String(value) : cleanText(String(value));
        return isHtml ? escapeHtml(text) : text;
    };

    return repairTokens(String(template)).replace(tokenRe, (whole, namespace, key) => stringify(tokenValue(namespace, key, bags)));
}
