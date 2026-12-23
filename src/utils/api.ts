import axios, { AxiosError } from 'axios';
import os from 'os';
import { IConfig } from './config';

// TESTINGBOT_API_URL points the CLI at another API host; the tests use it.
const apiUrl = (): string =>
	process.env.TESTINGBOT_API_URL || 'https://api.testingbot.com';

const DEFAULT_TIMEOUT_MS = 30_000;

export interface IApiRequest {
	method: 'GET' | 'POST' | 'PUT';
	path: string;
	data?: unknown;
	headers?: Record<string, string>;
	timeoutMs?: number;
}

export class ApiError extends Error {
	constructor(
		message: string,
		/** HTTP status; undefined when no response was received. */
		public readonly status?: number,
	) {
		super(message);
		this.name = 'ApiError';
	}
}

const describeBody = (body: any): string => {
	if (body && typeof body === 'object') {
		const text = body.error || body.message || body.errors;
		return typeof text === 'string' ? text : JSON.stringify(text ?? body);
	}
	// Plain text is worth showing; an HTML error page is not.
	const text = String(body ?? '').trim();
	return text.startsWith('<') ? '' : text.slice(0, 300);
};

/**
 * Calls the TestingBot API and returns the parsed JSON body. Everything that
 * goes wrong (no connection, timeout, HTTP error, a body that is not JSON)
 * rejects with an ApiError that has a readable message.
 */
export const apiRequest = async <T>(
	config: IConfig,
	request: IApiRequest,
): Promise<T> => {
	const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	let response;
	try {
		response = await axios.request({
			method: request.method,
			url: `${apiUrl()}/v1${request.path}`,
			auth: { username: config.auth.key, password: config.auth.secret },
			data: request.data,
			headers: {
				'User-Agent': `TB-Cypress-CLI (${os.arch()}/${os.platform()}/${os.release()})`,
				...request.headers,
			},
			timeout: timeoutMs,
			// `timeout` alone does not cover a connection that never opens.
			signal: AbortSignal.timeout(timeoutMs + 1000),
			responseType: 'text',
			transformResponse: (body) => body,
			validateStatus: () => true,
			maxBodyLength: Infinity,
			maxContentLength: Infinity,
			// Uploads are streams, which cannot be replayed on a redirect.
			maxRedirects: 0,
		});
	} catch (err) {
		const { code, message } = err as AxiosError;
		if (code === 'ECONNABORTED' || code === 'ERR_CANCELED') {
			throw new ApiError(
				`no response within ${Math.round(timeoutMs / 1000)} seconds`,
			);
		}
		// A refused connection has an empty message (AggregateError) on Node 20+.
		throw new ApiError(message || code || 'could not connect');
	}

	let body: any = response.data;
	let isJson = true;
	try {
		body = JSON.parse(response.data);
	} catch {
		isJson = false;
	}

	if (response.status < 200 || response.status > 299) {
		const detail = describeBody(body);
		throw new ApiError(
			`HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
			response.status,
		);
	}
	if (!isJson) {
		throw new ApiError('the response is not valid JSON', response.status);
	}
	return body as T;
};
