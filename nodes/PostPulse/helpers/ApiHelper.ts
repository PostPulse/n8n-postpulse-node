import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	IDataObject,
	IHttpRequestMethods,
	IHttpRequestOptions,
} from 'n8n-workflow';

import { toApiError } from './ApiError';

/**
 * Sends an authenticated request to the PostPulse API and returns the response body.
 *
 * A failed request is thrown as a NodeApiError titled with the API's own reason (see `toApiError`).
 *
 * @param itemIndex the input item the request is made for; omitted in loadOptions methods
 */
export async function makeApiRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: string,
	body?: IDataObject,
	qs?: IDataObject,
	itemIndex?: number,
): Promise<any> {
	const creds = await this.getCredentials('postPulseOAuth2Api') as { baseUrl?: string };
	const baseUrl = (creds.baseUrl || 'https://api.post-pulse.com').replace(/\/+$/, '');
	const url = `${baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
	const request = `${method} ${endpoint}`;

	// No ignoreHttpStatusErrors here: n8n refreshes an expired OAuth2 token only when the request rejects
	// with a 401, so resolving error statuses would silently stop the refresh. The API's error body is read
	// from the rejected request instead.
	const options: IHttpRequestOptions = {
		method,
		url,
		json: true,
		returnFullResponse: true,
	};
	if (body) options.body = body;
	if (qs) options.qs = qs;

	let response: any;
	try {
		response = await this.helpers.httpRequestWithAuthentication.call(
			this,
			'postPulseOAuth2Api',
			options,
		);
	} catch (error) {
		throw toApiError(this.getNode(), error, request, itemIndex);
	}

	// Error statuses reject above; kept in case a status still resolves
	if (response.statusCode >= 400) {
		throw toApiError(this.getNode(), response, request, itemIndex);
	}

	return response.body;
}
