import { storePresentation } from '@/settings/presentation';
export const STORE_TIME_ZONE = 'Asia/Manila'; // legacy fallback only
export function formatStoreDateTime(
    iso: string | null | undefined,
    timezone = storePresentation.value.timezone,
): string {
    if (!iso) return '';
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
        ? ''
        : new Intl.DateTimeFormat('en-PH', {
              timeZone: timezone,
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
              hour12: true,
          }).format(date);
}
export function formatStoreTime(
    iso: string | null | undefined,
    timezone = storePresentation.value.timezone,
): string {
    if (!iso) return '';
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
        ? ''
        : new Intl.DateTimeFormat('en-PH', {
              timeZone: timezone,
              hour: 'numeric',
              minute: '2-digit',
              hour12: true,
          }).format(date);
}

/**
 * Compact date for phone rows (#631): "Dec 7 · 9:27 PM", with the year
 * only when it isn't the current store year.
 */
export function formatStoreDateTimeShort(
    iso: string | null | undefined,
    timezone = storePresentation.value.timezone,
    now: Date = new Date(),
): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const year = (d: Date) =>
        new Intl.DateTimeFormat('en-PH', {
            timeZone: timezone,
            year: 'numeric',
        }).format(d);
    const day = new Intl.DateTimeFormat('en-PH', {
        timeZone: timezone,
        month: 'short',
        day: 'numeric',
        ...(year(date) === year(now) ? {} : { year: 'numeric' as const }),
    }).format(date);
    return `${day} · ${formatStoreTime(iso, timezone)}`;
}
