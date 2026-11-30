import type { IDataObject, INode, JsonObject } from 'n8n-workflow';

import { NodeApiError } from 'n8n-workflow';

type ErrorBody = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, any> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** A JSON object, or a string holding one; anything else is not an API error body. */
function toErrorBody(value: unknown): ErrorBody | undefined {
	if (isRecord(value)) {
		return value;
	}
	if (typeof value === 'string' && value.trim().startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(value);
			return isRecord(parsed) ? parsed : undefined;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/**
 * The response body of a failed PostPulse API request, from whatever carries it: the NodeApiError that
 * n8n's request helper throws (`context.data`, or `cause.response.data` of the axios error it wraps), a bare
 * axios error, or a full response (`{ statusCode, body }`).
 */
export function extractApiErrorBody(error: unknown): ErrorBody | undefined {
	if (!isRecord(error)) {
		return undefined;
	}
	const candidates = [
		error.context?.data,
		error.cause?.response?.data,
		error.response?.data,
		typeof error.statusCode === 'number' ? error.body : undefined,
	];
	for (const candidate of candidates) {
		const body = toErrorBody(candidate);
		if (body) {
			return body;
		}
	}
	return undefined;
}

/**
 * The reason an error body gives. The PostPulse backend answers `{"error": "<text>"}`, sometimes with a
 * `code`; the API gateway answers `{"message": "<text>"}`. A `code` is appended in parentheses.
 */
export function extractApiErrorDetail(body: ErrorBody): string | undefined {
	const nested = isRecord(body.error) ? body.error : undefined;
	const errors = Array.isArray(body.errors)
		? body.errors
				.map((entry) => asNonEmptyString(entry) ?? (isRecord(entry) ? asNonEmptyString(entry.message) : undefined))
				.filter((entry): entry is string => entry !== undefined)
		: [];
	const detail =
		asNonEmptyString(body.error) ??
		asNonEmptyString(body.message) ??
		asNonEmptyString(nested?.message) ??
		(errors.length > 0 ? errors.join('; ') : undefined);
	if (!detail) {
		return undefined;
	}
	const code = asNonEmptyString(body.code);
	return code ? `${detail} (${code})` : detail;
}

/** The HTTP status of a failed request, as a string, if any part of the error carries it. */
export function extractHttpCode(error: unknown): string | undefined {
	if (!isRecord(error)) {
		return undefined;
	}
	const status =
		asNonEmptyString(error.httpCode) ??
		error.cause?.response?.status ??
		error.response?.status ??
		error.statusCode;
	return status === undefined || status === null || status === '' ? undefined : String(status);
}

/**
 * Turns a failed PostPulse API request into the NodeApiError the node throws.
 *
 * n8n's own NodeApiError titles an HTTP error with a generic text ("Bad request - please check your
 * parameters") and keeps the API's reason only deep in the error details. When the response body gives a
 * reason, a new NodeApiError is built with that reason as its title and the status code and request in its
 * description. It has to be a new error built from a plain object: passing an existing NodeApiError to the
 * constructor returns that error unchanged and drops every option. The raw body stays in `context.data`.
 *
 * Without a reason in the body (a network error, a refresh that failed, an empty body), the error n8n built
 * is kept, so its own message is never replaced by a worse one.
 *
 * @param request the method and endpoint, e.g. `POST /v1/posts`
 */
export function toApiError(node: INode, error: unknown, request: string, itemIndex?: number): NodeApiError {
	const body = extractApiErrorBody(error);
	const detail = body ? extractApiErrorDetail(body) : undefined;

	if (!body || !detail) {
		const apiError = error instanceof NodeApiError ? error : new NodeApiError(node, error as JsonObject, { itemIndex });
		if (itemIndex !== undefined && apiError.context.itemIndex === undefined) {
			apiError.context.itemIndex = itemIndex;
		}
		return apiError;
	}

	const httpCode = extractHttpCode(error);
	// Without the body: the constructor would take the body's `code` for the HTTP status when there is none
	const apiError = new NodeApiError(node, { message: detail } as JsonObject, {
		message: detail,
		description: httpCode
			? `PostPulse API responded ${httpCode} to ${request}`
			: `PostPulse API request ${request} failed`,
		httpCode,
		itemIndex,
	});
	// The constructor swaps a message that mentions a Node.js error code (e.g. ETIMEDOUT) for its own text;
	// the title must stay PostPulse's reason
	apiError.message = detail;
	// Only a body read from an axios error lands in context.data; keep it there for the error details view
	apiError.context.data = body;
	return apiError;
}

/**
 * The output of a failed item under Continue on Fail: the error message, plus the description, the HTTP
 * status and the API's response body when the error has them, so a workflow can branch on them.
 */
export function toErrorOutput(error: unknown): IDataObject {
	const output: IDataObject = { error: error instanceof Error ? error.message : String(error) };
	if (!isRecord(error)) {
		return output;
	}
	const description = asNonEmptyString(error.description);
	if (description) {
		output.description = description;
	}
	const httpCode = asNonEmptyString(error.httpCode);
	if (httpCode) {
		output.httpCode = httpCode;
	}
	if (isRecord(error.context?.data)) {
		output.details = error.context.data;
	}
	return output;
}
