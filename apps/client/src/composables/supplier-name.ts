import api from '@/axios';
import type { Paginated, SupplierView } from '@grocery-pos/contracts';

/**
 * A supplier's name by id, read through `GET /suppliers` (archived too),
 * for deep-link notes when no loaded row names it (#584). '' when it is
 * unknown or the read fails: the note then says "this supplier".
 */
export async function lookupSupplierName(id: string): Promise<string> {
    try {
        for (let page = 1; page <= 50; page++) {
            const result = await api.get<Paginated<SupplierView>>(
                '/suppliers',
                { params: { page, limit: 100, status: 'all' } },
            );
            const rows = result.data?.data ?? [];
            const found = rows.find((row) => row._id === id);
            if (found) return found.name;
            if (!rows.length || page * 100 >= result.data.totalItems) break;
        }
    } catch {
        // Only the note's wording depends on it.
    }
    return '';
}
