/** Talking to the app's own server. */

function withQuery(path, params) {
    if (!params) return path;
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        search.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    const text = search.toString();
    return text ? `${path}?${text}` : path;
}

async function request(method, path, body) {
    let response;
    try {
        response = await fetch(path, {
            method,
            headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new Error('Email Manager is not answering. Check that it is still running in its terminal.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        // Most answers put the reason in `error`; the test-email ones in `message`.
        const reason = [data.error, data.message].find((text) => typeof text === 'string' && text.trim());
        const error = new Error(reason || `The request failed (${response.status}).`);
        error.status = response.status;
        error.data = data;
        throw error;
    }
    return data;
}

export const api = {
    get: (path, params) => request('GET', withQuery(path, params)),
    post: (path, body = {}) => request('POST', path, body),
    patch: (path, body = {}) => request('PATCH', path, body),
    del: (path, body = {}) => request('DELETE', path, body),
};
