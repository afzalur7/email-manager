const numberFormat = new Intl.NumberFormat('en-US');

export const fmt = (value) => numberFormat.format(Number(value) || 0);

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const shortDateFormat = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
const longDateFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** "3:41 pm" if today, otherwise "24 Nov, 3:41 pm". */
export function fmtDateTime(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return sameDay(date, new Date()) ? timeFormat.format(date) : `${shortDateFormat.format(date).replace(/,.*$/, '')}, ${timeFormat.format(date)}`;
}

export function fmtDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : shortDateFormat.format(date);
}

export function fmtLongDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : longDateFormat.format(date);
}

/** A length of time in words: "45 s", "12 h 30 min", "2 d 4 h". */
export function fmtDuration(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    if (total < 60) return `${total} s`;
    const minutes = Math.round(total / 60);
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours < 24) return rest ? `${hours} h ${rest} min` : `${hours} h`;
    const days = Math.floor(hours / 24);
    const dayHours = hours % 24;
    return dayHours ? `${days} d ${dayHours} h` : `${days} d`;
}

/** "30–60 s" */
export function fmtDelayRange(minSeconds, maxSeconds) {
    const min = Number(minSeconds);
    const max = Number(maxSeconds);
    return min === max ? fmtDuration(min) : `${fmtDuration(min).replace(/\s/g, '\u00a0')}–${fmtDuration(max)}`;
}

/** How long until a moment, or since it: "in 32 s", "2 min ago", "now". */
export function fmtRelative(value, now = Date.now()) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const diff = (date.getTime() - now) / 1000;
    if (Math.abs(diff) < 5) return 'now';
    if (diff > 0) return `in ${fmtDuration(diff)}`;
    return `${fmtDuration(-diff)} ago`;
}

/** How long one moment lasted from another. */
export function fmtSpan(from, to) {
    if (!from) return null;
    const end = to ? new Date(to).getTime() : Date.now();
    return fmtDuration((end - new Date(from).getTime()) / 1000);
}

export const plural = (count, singular, pluralWord = `${singular}s`) =>
    `${fmt(count)} ${Number(count) === 1 ? singular : pluralWord}`;
