// On-screen calendar dates. Hike instants, GPX timestamps, and stored strings stay as saved.
export const DISPLAY_DATE_FORMAT = "dd/mm/yyyy";

const EPOCH_MIN = 1e11;
const EPOCH_MAX = 1e14;

export function formatDisplayDate(value, locale) {
    const parts = calendarParts(value, locale);
    if (!parts) {
        if (value == null || value === "") return "";
        if (typeof value === "number" || value instanceof Date) return "";
        return String(value);
    }
    const token = {
        dd: pad(parts.day),
        mm: pad(parts.month),
        yyyy: String(parts.year),
    };
    return DISPLAY_DATE_FORMAT.replace(/dd|mm|yyyy/g, (part) => token[part]);
}

// Rewrites only the date inside an automatic "Hike - <date> <time>" title.
export function formatHikeTitleDate(name, locale) {
    return String(name ?? "").replace(
        /^(Hike - )(\d{1,4}\s*[\/.\-]\s*\d{1,2}\s*[\/.\-]\s*\d{1,4}\.?)/,
        (full, prefix, date) => `${prefix}${formatDisplayDate(date, locale)}`
    );
}

function calendarParts(value, locale) {
    if (value instanceof Date) return fromDate(value);
    if (typeof value === "number") {
        if (Number.isFinite(value) && value >= EPOCH_MIN && value <= EPOCH_MAX) return fromDate(new Date(value));
        return null;
    }
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{12,13}$/.test(trimmed)) {
        const epoch = Number(trimmed);
        if (epoch >= EPOCH_MIN && epoch <= EPOCH_MAX) return fromDate(new Date(epoch));
    }

    let match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
    if (match) return valid(Number(match[3]), Number(match[2]), Number(match[1]));

    const compact = trimmed.replace(/\s+/g, "").replace(/\.+$/g, "");
    // Padded slash dates are already dd/mm/yyyy, including dates this app now saves.
    match = compact.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (match) return valid(Number(match[1]), Number(match[2]), Number(match[3]));

    match = compact.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/);
    if (match) return valid(Number(match[3]), Number(match[2]), Number(match[1]));

    match = compact.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
    if (!match) return null;
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = Number(match[3]);
    let day = first;
    let month = second;
    if (first > 12 && second <= 12) {
        day = first;
        month = second;
    } else if (second > 12 && first <= 12) {
        day = second;
        month = first;
    } else if (dateFieldOrder(locale) === "mdy") {
        day = second;
        month = first;
    }
    return valid(day, month, year);
}

function dateFieldOrder(locale) {
    const sample = new Date(2026, 11, 7);
    let text = "";
    try {
        text = sample.toLocaleDateString(locale);
    } catch {
        text = sample.toLocaleDateString();
    }
    const first = (String(text).match(/\d+/) || [""])[0];
    if (first === "12") return "mdy";
    if (first === "2026") return "ymd";
    return "dmy";
}

function fromDate(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
    return { day: date.getDate(), month: date.getMonth() + 1, year: date.getFullYear() };
}

function valid(day, month, year) {
    if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return null;
    if (year < 1000 || year > 9999 || month < 1 || month > 12) return null;
    const maxDay = new Date(year, month, 0).getDate();
    if (day < 1 || day > maxDay) return null;
    return { day, month, year };
}

function pad(value) {
    return String(value).padStart(2, "0");
}
