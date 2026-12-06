import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/**
 * A very small page router on top of the browser's history, so pages have
 * real addresses (/campaigns/abc?connected=…) and the back button works.
 */

const RouterContext = createContext(null);

const readAddress = () => ({ path: window.location.pathname, search: window.location.search });

export function RouterProvider({ children }) {
    const [address, setAddress] = useState(readAddress);

    useEffect(() => {
        const onPopState = () => setAddress(readAddress());
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    const navigate = useCallback(
        (to, { replace = false } = {}) => {
            if (replace) window.history.replaceState(null, '', to);
            else window.history.pushState(null, '', to);
            setAddress(readAddress());
            window.scrollTo(0, 0);
        },
        [],
    );

    const value = useMemo(() => ({ ...address, navigate }), [address, navigate]);
    return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter() {
    return useContext(RouterContext);
}

/** What comes after the "?" in the page's address. */
export function useSearchParams() {
    const { search } = useRouter();
    return useMemo(() => new URLSearchParams(search), [search]);
}

/** Clicking navigates within the app; opening in a new tab still works as a normal link. */
export function Link({ to, className, children, ...rest }) {
    const { navigate } = useRouter();
    return (
        <a
            href={to}
            className={className}
            onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                navigate(to);
            }}
            {...rest}
        >
            {children}
        </a>
    );
}

/** The parts of the current address: /campaigns/abc → ['campaigns', 'abc']. */
export function usePathParts() {
    const { path } = useRouter();
    return path.split('/').filter(Boolean);
}
