import type {
	IExecuteFunctions,
} from 'n8n-workflow';

import { NodeOperationError } from 'n8n-workflow';
import { makeApiRequest } from '../helpers/ApiHelper';

/**
 * Comments under the user's posts. Which platforms take comments, and how long a comment may be, is the API's
 * decision: an unsupported platform or a too long text comes back as the API's error.
 */
export async function executeCommentOperation(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<any> {
	if (operation === 'create') {
		return await createComment.call(this, itemIndex);
	} else if (operation === 'getAll') {
		return await getComments.call(this, itemIndex);
	} else if (operation === 'cancel') {
		return await cancelComment.call(this, itemIndex);
	}

	throw new NodeOperationError(this.getNode(), `Unknown comment operation: ${operation}`, { itemIndex });
}

/** Creates a comment; on a post that is not published yet it waits for the post and goes out right after it. */
async function createComment(this: IExecuteFunctions, itemIndex: number): Promise<any> {
	const postId = this.getNodeParameter('commentPostId', itemIndex) as number;
	const text = this.getNodeParameter('commentText', itemIndex) as string;

	return await makeApiRequest.call(this, 'POST', '/v1/comments', { postId, text }, undefined, itemIndex);
}

/** The comments of a post, oldest first, each with its status and error. */
async function getComments(this: IExecuteFunctions, itemIndex: number): Promise<any> {
	const postId = this.getNodeParameter('commentPostId', itemIndex) as number;

	return await makeApiRequest.call(this, 'GET', '/v1/comments', undefined, { postId }, itemIndex);
}

/**
 * Cancels a comment that is not published yet, or removes a failed one. The API answers 204 without a body, so the
 * output names the comment. A published comment, or one being sent, is refused with a 409.
 */
async function cancelComment(this: IExecuteFunctions, itemIndex: number): Promise<any> {
	const commentId = this.getNodeParameter('commentId', itemIndex) as number;

	await makeApiRequest.call(this, 'DELETE', `/v1/comments/${commentId}`, undefined, undefined, itemIndex);

	return { cancelled: true, commentId };
}
