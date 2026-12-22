import { vi } from 'vitest';

/**
 * Replaces BroadcastChannel with one that delivers at once, cloning as the
 * browser does, to every other open channel of the same name. `sent` keeps
 * every message.
 */
export function stubBroadcastChannel() {
    const open = new Set<Fake>();
    const sent: Record<string, unknown>[] = [];
    class Fake {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        constructor(readonly name: string) {
            open.add(this);
        }
        postMessage(data: unknown) {
            const copy = structuredClone(data);
            sent.push(copy as Record<string, unknown>);
            for (const other of [...open])
                if (other !== this && other.name === this.name)
                    other.onmessage?.({ data: structuredClone(copy) });
        }
        close() {
            open.delete(this);
        }
    }
    vi.stubGlobal('BroadcastChannel', Fake);
    return { sent, open };
}
