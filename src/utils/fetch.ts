import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { getSession } from 'next-auth/react';
import { authOptions } from '@/utils/auth';

interface NextFetchConfig extends RequestInit {
    next?: {
        revalidate?: number | false;
        tags?: string[];
    };
}

// Racing instead of passing an AbortSignal keeps Next's per-render request memoization.
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Wrapper around `fetch` to access api.zhuartcc.org.
 *
 * ### Return Type
 * The function optionally takes a single type parameter for the de-serialized return type of the API route.
 *
 * ```ts
 * const connections = fetchApi<OnlineConnection[]>('/connections/online/')
 * ```
 *
 * @param route API route following /api (e.g. /connections/online/)
 * @param config Configuration for cache control
 */
export async function fetchApi<T extends Record<string, unknown> | unknown[]>(route: string, config?: NextFetchConfig): Promise<T> {
    const session = await (typeof window === 'undefined' ? getServerSession(authOptions) : getSession());

    const headers = new Headers(config?.headers);

    if (!(config?.body instanceof FormData)) {
        headers.append('Content-Type', 'application/json');
    }

    // The API returns 401 for a bad token even on public routes.
    if (session && !session.error) {
        headers.append('Authorization', `Bearer ${session.accessToken}`);
    }

    const request = fetch(`${process.env.NEXT_PUBLIC_API_URL}/api${route}`, { ...config, headers })
        .then(async (resp) => {
            if (!resp.ok) {
                // A throw here would land on global-error, where SessionGuard can't recover the session.
                if (resp.status === 401 && typeof window === 'undefined') {
                    redirect('/api/auth/signin');
                }

                // Surface the API's error detail and body so callers can react.
                const body = await resp.json().catch(() => null);
                const detail = typeof body?.detail === 'string'
                    ? body.detail
                    : (Array.isArray(body?.non_field_errors) ? body.non_field_errors[0] : null);
                const error = new Error(detail ?? `${resp.url}: ${resp.status} ${resp.statusText}`);
                return Promise.reject(Object.assign(error, { status: resp.status, body }));
            }

            if (resp.headers.get('Content-Type') === 'application/json') {
                return resp.json();
            }

            return undefined;
        });

    // Reads give up before Cloudflare's 100-second origin timeout; writes may be slow uploads.
    return (config?.method ?? 'GET') === 'GET' ? withTimeout(request, 15_000, `${route} timed out`) : request;
}
