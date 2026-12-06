// Invisible characters that sneak into copy-pasted addresses.
const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const EMAIL_RE =
    /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/**
 * Clean and check an email address.
 *
 * Fixes the mistakes that really occur in the people data without asking: stray
 * spaces, invisible characters and a trailing dot ("name@school.k12.nj.us.").
 * Anything else that is not a valid address is reported as such and is never
 * sent to.
 *
 * @returns {{ email: string|null, valid: boolean, reason: string|null, fixed?: boolean }}
 */
export function cleanEmail(raw) {
    if (typeof raw !== 'string') return { email: null, valid: false, reason: 'missing address' };

    const original = raw.trim();
    let email = raw.replace(ZERO_WIDTH, '').trim();
    if (!email) return { email: null, valid: false, reason: 'missing address' };
    email = email.replace(/\.+$/, '');

    const at = email.lastIndexOf('@');
    if (at > 0) {
        email = `${email.slice(0, at).trim()}@${email.slice(at + 1).trim().toLowerCase()}`;
    }

    if (email.length > 254 || !EMAIL_RE.test(email)) {
        return { email, valid: false, reason: 'not a valid address' };
    }
    return { email, valid: true, reason: null, fixed: email !== original };
}

// Spaces that take no width or break no line, and the "Â" that a mis-decoded
// non-breaking space leaves behind.
const ZERO_WIDTH_SPACE = /[\u200B\u2060\uFEFF]/g;
const FORMATTING_MARK = /[\u200C-\u200F\u202A-\u202E]/g;
// "Â" only when it dangles: not followed by a letter, as in the real name "Ân".
const DANGLING_A_CIRCUMFLEX = /\u00C2(?![A-Za-z\u00C0-\u024F])/g;

// Where Windows-1252 puts the characters 0x80–0x9F. Every other byte up to
// 0xFF is simply its own code point.
const WINDOWS_1252_HIGH = new Map(
    Object.entries({
        0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
        0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
        0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
        0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
    }).map(([codePoint, byte]) => [Number(codePoint), byte]),
);

// How the first byte of an accented letter, a curly quote or an Arabic letter
// looks once it has been read as a letter itself: "Ã©" for é, "â€™" for ’.
const MOJIBAKE_TELLTALE = /[\u00C2\u00C3\u00D8-\u00DB\u00E2\u00E3]/;

// What is left of a character whose last byte was lost in the import
// ("GoodwinÂ¬â€"). These are no-one's name, so at the edge of a name they go.
const LEFTOVER_FRAGMENT = /[\u00AC\u00E2\u20AC\u0080-\u009F]+/g;

function sweepFragments(text) {
    return text.replace(LEFTOVER_FRAGMENT, (fragment, offset) => {
        const atAnEdge = offset === 0 || offset + fragment.length === text.length;
        const nextToASpace = text[offset - 1] === ' ' || text[offset + fragment.length] === ' ';
        return atAnEdge || nextToASpace ? '' : fragment;
    });
}

/** The single byte this character would be if the text had been read as Windows-1252, or null. */
function byteOf(character) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0xff) return codePoint;
    return WINDOWS_1252_HIGH.get(codePoint) ?? null;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Undo one round of "UTF-8 text read as Windows-1252", the other mistake the
 * old imports left behind: "RenÃ©e" becomes "Renée" and "Oâ€™Keefe" becomes
 * "O’Keefe".
 *
 * Stretches of characters that could each be one byte are read back as bytes
 * and decoded as UTF-8, but only where the tell-tale of a mis-read
 * character appears, and only if the bytes really are UTF-8. So "José",
 * "Trần", "São" and the name "Ân" are left exactly as they are.
 */
function undoMojibake(text) {
    let result = '';
    let run = '';
    const flush = () => {
        if (!run) return;
        let fixed = run;
        if (MOJIBAKE_TELLTALE.test(run)) {
            try {
                fixed = strictUtf8.decode(Uint8Array.from([...run].map(byteOf)));
            } catch {
                // Not UTF-8 after all: it was ordinary text.
            }
        }
        result += fixed;
        run = '';
    };
    for (const character of text) {
        if (byteOf(character) !== null) run += character;
        else flush(), (result += character);
    }
    flush();
    return result;
}

/**
 * Tidy up a name (or other short text) taken from the people database.
 *
 * A spreadsheet import left a stray "Â" on some 4,900 candidate names
 * ("HannahÂ", "AnnÂ"), mis-decoded the accented letters and quotes of a few
 * hundred more ("RenÃ©e", "Oâ€™Keefe"), and put non-breaking or invisible
 * spaces inside others. Without this, about one email in twenty would open
 * with "Hi HannahÂ,".
 */
export function cleanText(value) {
    if (typeof value !== 'string') return value;
    // A dangling "Â" would cut the character in front of it short, so it goes first.
    const tidy = (text) =>
        text
            .replace(/\u00A0/g, ' ')
            .replace(ZERO_WIDTH_SPACE, ' ')
            .replace(FORMATTING_MARK, '')
            .replace(DANGLING_A_CIRCUMFLEX, '')
            .replace(/\s+/g, ' ')
            .trim();
    // Some names went through the wrong decoding twice.
    return sweepFragments(tidy(undoMojibake(undoMojibake(tidy(value))))).trim();
}

export function domainOf(email) {
    const at = String(email).lastIndexOf('@');
    return at >= 0 ? email.slice(at + 1).toLowerCase() : '';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keep only well-formed ids from a list coming from the browser. */
export function uuidList(values) {
    if (!Array.isArray(values)) return [];
    return [...new Set(values.filter((value) => typeof value === 'string' && UUID_RE.test(value)))];
}

export function isUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value);
}
