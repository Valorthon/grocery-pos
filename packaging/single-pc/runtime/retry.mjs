// Windows refuses to move or replace a file, or a folder holding it, while
// another process has it open (a health check reading a status file, a virus
// scanner), and to open one that is just being deleted: EPERM, EACCES or
// EBUSY, usually for milliseconds (#719). Such a call is repeated for a few
// seconds before its error counts. Other systems have no such errors.
import { rename, rm } from 'node:fs/promises';

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

export async function retryBusy(
    run,
    {
        platform = process.platform,
        timeoutMs = 5000,
        intervalMs = 20,
        now = () => performance.now(),
        busy = BUSY,
    } = {},
) {
    const end = now() + timeoutMs;
    for (;;) {
        try {
            return await run();
        } catch (error) {
            if (platform !== 'win32' || !busy.has(error?.code) || now() >= end)
                throw error;
        }
        await new Promise((done) => setTimeout(done, intervalMs));
    }
}

/** `rename` that waits out another process's open handle on Windows. */
export const renameBusy = (from, to, options) =>
    retryBusy(() => rename(from, to), options);

/** `rm` likewise. A folder whose deleted files another process still holds
 *  counts as not empty until they are closed. */
export const rmBusy = (path, options, retry) =>
    retryBusy(() => rm(path, options), {
        busy: new Set([...BUSY, 'ENOTEMPTY']),
        ...retry,
    });
