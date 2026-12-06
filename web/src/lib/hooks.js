import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/**
 * Load data from the app and keep it in state.
 *
 * `deps` says when to load again. While loading, the previous data stays on
 * screen, so a page does not blink when only a filter changed. A slow answer
 * that arrives after a newer one is ignored.
 */
export function useFetch(path, params, deps = [], { pollMs = 0 } = {}) {
    const [state, setState] = useState({ data: null, error: null, loading: true });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let alive = true;
        setState((previous) => ({ ...previous, loading: !previous.data, error: null }));
        api
            .get(path, params)
            .then((data) => alive && setState({ data, error: null, loading: false }))
            .catch((error) => alive && setState((previous) => ({ ...previous, error, loading: false })));
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [...deps, attempt]);

    useEffect(() => {
        if (!pollMs) return undefined;
        const timer = setInterval(() => setAttempt((value) => value + 1), pollMs);
        return () => clearInterval(timer);
    }, [pollMs]);

    const reload = useCallback(() => setAttempt((value) => value + 1), []);
    return { ...state, reload };
}

/** A value that only changes once typing has paused. */
export function useDebounced(value, delay = 300) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return debounced;
}

/** The current time, refreshed each second while `active`. For live countdowns. */
export function useNow(active = true) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return undefined;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [active]);
    return now;
}

/** Run an async action with a busy flag and an error message, the usual form of a button click. */
export function useAction() {
    const [busy, setBusy] = useState(false);
    const alive = useRef(true);
    useEffect(() => () => {
        alive.current = false;
    }, []);
    const run = useCallback(async (work) => {
        setBusy(true);
        try {
            return await work();
        } finally {
            if (alive.current) setBusy(false);
        }
    }, []);
    return { busy, run };
}

/** True once the component has been painted once; used to fade content in. */
export function useMounted() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    return mounted;
}

/**
 * Like useFetch, for anything that is not a plain GET: `loader` is an async
 * function that returns the data. It is re-run whenever `deps` change.
 */
export function useAsync(loader, deps = [], { enabled = true } = {}) {
    const [state, setState] = useState({ data: null, error: null, loading: true });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!enabled) return undefined;
        let alive = true;
        setState((previous) => ({ ...previous, loading: !previous.data, error: null }));
        loader()
            .then((data) => alive && setState({ data, error: null, loading: false }))
            .catch((error) => alive && setState((previous) => ({ ...previous, error, loading: false })));
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [...deps, attempt, enabled]);

    const reload = useCallback(() => setAttempt((value) => value + 1), []);
    return { ...state, loading: enabled && state.loading, reload };
}
