/**
 * Convert Quill's CSS-class-based formatting to inline styles.
 *
 * Adapted from an earlier mailing app of the same author, so an email written
 * in the editor here looks the same as one sent from there.
 *
 * Quill serialises alignment, indentation, font-size and font-family as CSS
 * classes — e.g. `<p class="ql-align-center">` — that are only defined in the
 * editor's stylesheet. Mail clients strip classes and `<style>` blocks, so the
 * formatting is rewritten as inline CSS at send time.
 */

/* ── class → inline-CSS maps ──────────────────────────────────────────── */

const ALIGN = {
    'ql-align-center': 'text-align: center;',
    'ql-align-right': 'text-align: right;',
    'ql-align-justify': 'text-align: justify;',
    'ql-align-left': 'text-align: left;',
};

const SIZE = {
    'ql-size-small': 'font-size: 12px;',
    'ql-size-large': 'font-size: 18px;',
    'ql-size-huge': 'font-size: 24px;',
};

const FONT = {
    'ql-font-serif': 'font-family: Georgia, Times New Roman, serif;',
    'ql-font-monospace': 'font-family: Monaco, Consolas, "Courier New", monospace;',
};

const BASE_TAG_STYLES = {
    p: 'margin: 0 0 12px 0; font-size: 15px; line-height: 1.75; color: #111827; word-break: normal;',
    div: 'margin: 0 0 12px 0; font-size: 15px; line-height: 1.75; color: #111827; word-break: normal;',
    h1: 'font-size: 26px; font-weight: 800; line-height: 1.25; margin: 0 0 16px 0; color: #111827; word-break: normal;',
    h2: 'font-size: 20px; font-weight: 700; line-height: 1.3; margin: 16px 0 12px 0; color: #111827; word-break: normal;',
    h3: 'font-size: 17px; font-weight: 600; line-height: 1.4; margin: 12px 0 8px 0; color: #111827; word-break: normal;',
    ul: 'margin: 0 0 16px 0; padding-left: 24px; color: #111827;',
    ol: 'margin: 0 0 16px 0; padding-left: 24px; color: #111827;',
    li: 'margin-bottom: 6px; font-size: 15px; line-height: 1.75; color: #111827; word-break: normal;',
    a: 'color: #4f46e5; text-decoration: underline; font-weight: 600;',
    blockquote: 'border-left: 4px solid #e5e7eb; padding-left: 16px; margin: 0 0 12px 0; color: #4b5563; font-style: italic;',
    img: 'max-width: 100%; height: auto;',
};

/**
 * CSS properties this function manages. When merging with an existing inline
 * style these are dropped first, so the Quill-derived value wins.
 *
 * Wrapping properties are stripped and not replaced: Gmail's mobile reflow
 * treats break-word rules aggressively and splits words mid-word.
 */
const MANAGED_PROPS = new Set([
    'text-align',
    'font-size',
    'font-family',
    'padding-left',
    'direction',
    'word-break',
    'overflow-wrap',
    'word-wrap',
    'white-space',
    'hyphens',
]);

/** True when the HTML already has the wrapper added below. */
export function hasEmailContainer(html) {
    return String(html || '').includes('data-email-container');
}

/**
 * Rewrite every Quill CSS class and baseline HTML tag to equivalent inline styles.
 * @param {string} html
 * @returns {string}
 */
export function quillClassesToInlineStyles(html) {
    if (!html || typeof html !== 'string') return html || '';

    let transformed = html.replace(/<(\w+)([^>]*?)>/gi, (full, tag, attrs) => {
        const lowerTag = tag.toLowerCase();
        const baseStyle = BASE_TAG_STYLES[lowerTag] || '';

        const classMatch = attrs.match(/\bclass\s*=\s*"([^"]*)"/i);
        const classes = classMatch ? classMatch[1].split(/\s+/) : [];
        const classProps = [];

        for (const cls of classes) {
            if (ALIGN[cls]) {
                classProps.push(ALIGN[cls]);
            } else if (SIZE[cls]) {
                classProps.push(SIZE[cls]);
            } else if (FONT[cls]) {
                classProps.push(FONT[cls]);
            } else if (cls === 'ql-direction-rtl') {
                classProps.push('direction: rtl;');
            } else {
                const indentMatch = cls.match(/^ql-indent-(\d+)$/);
                if (indentMatch) {
                    classProps.push(`padding-left: ${Number.parseInt(indentMatch[1], 10) * 3}em;`);
                }
            }
        }

        const styleMatch = attrs.match(/\bstyle\s*=\s*"([^"]*)"/i);
        if (styleMatch) {
            const kept = styleMatch[1]
                .split(';')
                .map((declaration) => declaration.trim())
                .filter((declaration) => {
                    if (!declaration) return false;
                    return !MANAGED_PROPS.has(declaration.split(':')[0].trim().toLowerCase());
                })
                .map((declaration) => (declaration.endsWith(';') ? declaration : `${declaration};`));
            const merged = [baseStyle, ...kept, ...classProps].filter(Boolean).join(' ');
            return `<${tag}${attrs.replace(styleMatch[0], `style="${merged.trim()}"`)}>`;
        }
        if (baseStyle || classProps.length > 0) {
            const merged = [baseStyle, ...classProps].filter(Boolean).join(' ');
            return `<${tag}${attrs} style="${merged.trim()}">`;
        }

        return full;
    });

    if (!transformed.includes('data-email-container')) {
        transformed =
            `<div data-email-container="true" style="font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; ` +
            `font-size: 15px; line-height: 1.75; color: #111827;">${transformed}</div>`;
    }

    return transformed;
}
