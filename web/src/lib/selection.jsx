import { createContext, useContext, useEffect, useMemo, useState } from 'react';

/**
 * Who is picked for the next email.
 *
 * The selection holds record ids per list (candidates, contacts, schools) and
 * survives a reload. Nothing is sent to the server until the campaign is
 * reviewed, so ticking boxes on a list of 80,000 people stays instant.
 */

const STORAGE_KEY = 'email-manager.selection.v1';
export const SELECTION_TYPES = ['candidates', 'contacts', 'schools'];

const empty = () => ({ candidates: new Set(), contacts: new Set(), schools: new Set() });

function load() {
    try {
        const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return Object.fromEntries(SELECTION_TYPES.map((type) => [type, new Set(Array.isArray(stored[type]) ? stored[type] : [])]));
    } catch {
        return empty();
    }
}

const SelectionContext = createContext(null);

export function SelectionProvider({ children }) {
    const [selected, setSelected] = useState(load);

    useEffect(() => {
        try {
            const stored = Object.fromEntries(SELECTION_TYPES.map((type) => [type, [...selected[type]]]));
            localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
        } catch {
            // A selection too large to store, or storage turned off: it simply will not survive a reload.
        }
    }, [selected]);

    const value = useMemo(() => {
        const update = (type, ids, present) =>
            setSelected((previous) => {
                const next = new Set(previous[type]);
                for (const id of ids) {
                    if (present) next.add(id);
                    else next.delete(id);
                }
                return { ...previous, [type]: next };
            });

        const counts = Object.fromEntries(SELECTION_TYPES.map((type) => [type, selected[type].size]));
        return {
            selected,
            counts,
            total: counts.candidates + counts.contacts + counts.schools,
            has: (type, id) => selected[type].has(id),
            add: (type, ids) => update(type, ids, true),
            remove: (type, ids) => update(type, ids, false),
            toggle: (type, id) => update(type, [id], !selected[type].has(id)),
            clearType: (type) => setSelected((previous) => ({ ...previous, [type]: new Set() })),
            clear: () => setSelected(empty()),
            /** The selection as the server expects it in a request. */
            payload: () => Object.fromEntries(SELECTION_TYPES.map((type) => [`${type.slice(0, -1)}Ids`, [...selected[type]]])),
        };
    }, [selected]);

    return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function useSelection() {
    return useContext(SelectionContext);
}
