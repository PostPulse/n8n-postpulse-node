import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	type ILoadOptionsFunctions,
} from 'n8n-workflow';

import { executeAccountOperation } from './resources/AccountResource';
import { executeCommentOperation } from './resources/CommentResource';
import { executeMediaOperation } from './resources/MediaResource';
import { executePostOperation } from './resources/PostResource';
import { toErrorOutput } from './helpers/ApiError';
import { makeApiRequest } from './helpers/ApiHelper';
import { TIKTOK_PRIVACY_LEVEL_LABELS, fetchTikTokCreatorInfo } from './helpers/TikTokHelper';

// The Post dropdown of Get Delivery Summary lists the account's broadcasts of this many recent days
const WHATSAPP_POSTS_LOOKBACK_DAYS = 30;
// The posts list has no post IDs, so each WhatsApp schedule is read on its own; this bounds those requests
const MAX_WHATSAPP_SCHEDULES = 20;
// The API's headerFormat of a template with a video header; also the suffix of such a template's value
const WHATSAPP_VIDEO_HEADER = 'VIDEO';

/** A one-line label of a broadcast: its UTC time and the start of its text, or the template name. */
function whatsAppPostLabel(scheduledTime: string | undefined, text: string): string {
	const time = scheduledTime ? `${scheduledTime.slice(0, 16).replace('T', ' ')} UTC` : 'Not scheduled';
	const oneLine = text.replace(/\s+/g, ' ').trim();
	return `${time} - ${oneLine.length > 60 ? `${oneLine.slice(0, 60)}...` : oneLine}`;
}

export class PostPulse implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'PostPulse',
		name: 'postPulse',
		icon: { light: 'file:postpulse.svg', dark: 'file:postpulse.dark.svg' },
		usableAsTool: true,
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Interact with PostPulse API to manage social media posts',
		defaults: {
			name: 'PostPulse',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'postPulseOAuth2Api',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Account',
						value: 'account',
					},
					{
						name: 'Comment',
						value: 'comment',
					},
					{
						name: 'Media',
						value: 'media',
					},
					{
						name: 'Post',
						value: 'post',
					},
				],
				default: 'post',
			},
			// Account Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['account'],
					},
				},
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'Get connected social media accounts',
						action: 'Get connected accounts',
					},
					{
						name: 'Get Connected Chats',
						value: 'getConnectedChats',
						description: 'Get connected chats for an account',
						action: 'Get connected chats',
					},
					{
						name: 'Get Contact Lists',
						value: 'getContactLists',
						description: 'Get the contact lists of a WhatsApp account',
						action: 'Get contact lists',
					},
					{
						name: 'Get Templates',
						value: 'getTemplates',
						description: 'Get the message templates of a WhatsApp account',
						action: 'Get templates',
					},
				],
				default: 'getAll',
			},
			// Account Fields
			{
				displayName: 'Account ID',
				name: 'accountId',
				type: 'number',
				required: true,
				default: 0,
				displayOptions: {
					show: {
						resource: ['account'],
						operation: ['getConnectedChats'],
					},
				},
				description: 'ID of the account to get connected chats for',
			},
			// Comment Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['comment'],
					},
				},
				// Cancel, not Delete: the API cancels only a comment that is not published yet, so a published comment
				// stays on the platform
				options: [
					{
						name: 'Create',
						value: 'create',
						description: 'Comment on a post. A comment on a post that is not published yet waits for it and goes out right after it.',
						action: 'Create a comment',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'Get the comments of a post with their status',
						action: 'Get many comments',
					},
					{
						name: 'Cancel',
						value: 'cancel',
						description: 'Cancel a comment that is not published yet, or remove a failed one',
						action: 'Cancel a comment',
					},
				],
				default: 'create',
			},
			// Comment Fields. The post field has its own name: `postId` is the dropdown of Get Delivery Summary.
			{
				displayName: 'Post ID',
				name: 'commentPostId',
				type: 'number',
				required: true,
				default: 0,
				displayOptions: {
					show: {
						resource: ['comment'],
						operation: ['create', 'getAll'],
					},
				},
				description: 'ID of the post the comments are under',
				hint: 'The ID of the post inside the publication (publications[].posts[].id in the Schedule response), not the ID of the schedule',
			},
			{
				displayName: 'Text',
				name: 'commentText',
				type: 'string',
				typeOptions: {
					rows: 4,
				},
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['comment'],
						operation: ['create'],
					},
				},
				description: 'Text of the comment. Its length limit is the platform\'s.',
			},
			{
				displayName: 'Comment ID',
				name: 'commentId',
				type: 'number',
				required: true,
				default: 0,
				displayOptions: {
					show: {
						resource: ['comment'],
						operation: ['cancel'],
					},
				},
				description: 'ID of the comment to cancel (ID in the output of Create or Get Many)',
			},
			// Media Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['media'],
					},
				},
				options: [
					{
						name: 'Upload',
						value: 'upload',
						description: 'Upload media file',
						action: 'Upload media',
					},
					{
						name: 'Get Upload Status',
						value: 'getUploadStatus',
						description: 'Get the status of a media import job',
						action: 'Get upload status',
					},
				],
				default: 'upload',
			},
			// Post Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['post'],
					},
				},
				// The values predate the names: `scheduleLight` is shown as "Schedule" and `schedule` as "Schedule (Advanced)".
				// Saved workflows store the value, so the values must not change. For the same reason the default stays
				// `schedule`: n8n does not save a parameter that equals its default.
				options: [
					{
						name: 'Schedule',
						value: 'scheduleLight',
						description: 'Schedule a post to one account, with the fields of its platform',
						action: 'Schedule a post',
					},
					{
						name: 'Schedule (Advanced)',
						value: 'schedule',
						description: 'Schedule a post to several accounts or as a draft, with platform settings as JSON',
						action: 'Schedule an advanced post',
					},
					{
						name: 'Get Delivery Summary',
						value: 'getDeliverySummary',
						description: 'Get how many messages of a WhatsApp broadcast were delivered, read or failed',
						action: 'Get delivery summary',
					},
				],
				default: 'schedule',
			},
			// WhatsApp account of Account Get Contact Lists / Get Templates and Post Get Delivery Summary
			{
				displayName: 'WhatsApp Account Name or ID',
				name: 'whatsappAccount',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getWhatsAppAccounts',
				},
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['account', 'post'],
						operation: ['getContactLists', 'getTemplates', 'getDeliverySummary'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Post Name or ID',
				name: 'postId',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getWhatsAppPosts',
					loadOptionsDependsOn: ['whatsappAccount'],
				},
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['getDeliverySummary'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				hint: `Broadcasts of the last ${WHATSAPP_POSTS_LOOKBACK_DAYS} days, newest first. An ID is the ID of the post inside the publication (publications[].posts[].id in the Schedule response), not the ID of the schedule.`,
			},
			// Media Upload Fields
			{
				displayName: 'Upload Source',
				name: 'uploadSource',
				type: 'options',
				options: [
					{
						name: 'From File',
						value: 'file',
						description: 'Upload a binary file from the workflow',
					},
					{
						name: 'From Public URL',
						value: 'url',
						description: 'Import media from a public URL',
					},
				],
				default: 'file',
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
					},
				},
				description: 'Choose whether to upload a file or import from a URL',
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
						uploadSource: ['file'],
					},
				},
				description: 'Name of the binary property which contains the file to upload',
			},
			{
				displayName: 'URL',
				name: 'url',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
						uploadSource: ['url'],
					},
				},
				description: 'Public URL of the media to import',
				placeholder: 'https://example.com/image.jpg',
			},
			{
				displayName: 'Filename Hint',
				name: 'filenameHint',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
						uploadSource: ['url'],
					},
				},
				description: 'Optional filename hint for the imported media (max 255 characters)',
				placeholder: 'my-image.jpg',
			},
			{
				displayName: 'Wait for Completion',
				name: 'waitForCompletion',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
						uploadSource: ['url'],
					},
				},
				description: 'Whether to poll the import status until the media is ready or the import fails, instead of returning immediately with the import ID',
			},
			{
				displayName: 'Polling Interval (Seconds)',
				name: 'pollingInterval',
				type: 'number',
				default: 2,
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
						uploadSource: ['url'],
						waitForCompletion: [true],
					},
				},
				description: 'How often to check the import status (in seconds)',
			},
			{
				displayName: 'Max Wait Time (Seconds)',
				name: 'maxWaitTime',
				type: 'number',
				default: 120,
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['upload'],
						uploadSource: ['url'],
						waitForCompletion: [true],
					},
				},
				description: 'Maximum time to wait for the import to complete before timing out (in seconds)',
			},
			// Media Get Upload Status Fields
			{
				displayName: 'Import ID',
				name: 'importId',
				type: 'number',
				default: 0,
				required: true,
				displayOptions: {
					show: {
						resource: ['media'],
						operation: ['getUploadStatus'],
					},
				},
				description: 'The ID of the media import job to check status for',
			},
			// Post Schedule (Advanced) Fields, operation value `schedule`
			{
				displayName: 'Schedule Mode',
				name: 'scheduleMode',
				type: 'options',
				options: [
					{
						name: 'Post Now',
						value: 'now',
					},
					{
						name: 'Schedule for Later',
						value: 'scheduled',
					},
				],
				default: 'scheduled',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['schedule'],
					},
				},
				description: 'Choose whether to post immediately or schedule for a specific time',
			},
			{
				displayName: 'Scheduled Time',
				name: 'scheduledTime',
				type: 'dateTime',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['schedule'],
						scheduleMode: ['scheduled'],
					},
				},
				description: 'When to schedule the post. The time will be interpreted using the workflow timezone (see Workflow Settings).',
			},
			{
				displayName: 'Scheduled Time is interpreted using the Workflow Timezone (see Workflow Settings)',
				name: 'timezoneNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['schedule'],
						scheduleMode: ['scheduled'],
					},
				},
			},
			{
				displayName: 'Is Draft',
				name: 'isDraft',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['schedule'],
					},
				},
				description: 'Whether this is a draft post',
			},
			{
				displayName: 'Publications',
				name: 'publications',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['schedule'],
					},
				},
				default: {},
				options: [
					{
						name: 'publication',
						displayName: 'Publication',
						values: [
							{
								displayName: 'Social Media Account ID',
								name: 'socialMediaAccountId',
								type: 'number',
								required: true,
								default: 0,
								description: 'ID of the social media account to post to',
							},
							{
								displayName: 'Platform Settings',
								name: 'platformSettings',
								type: 'json',
								required: true,
								default: '{}',
								description: 'Platform-specific settings as JSON object',
							},
							{
								displayName: 'Posts',
								name: 'posts',
								type: 'fixedCollection',
								typeOptions: {
									multipleValues: true,
								},
								default: {},
								options: [
									{
										name: 'post',
										displayName: 'Post',
										values: [
											{
												displayName: 'Attachment Paths',
												name: 'attachmentPaths',
												type: 'fixedCollection',
												typeOptions: {
													multipleValues: true,
												},
												default: {},
												description: 'Paths to media attachments',
												options: [
													{
														name: 'path',
														displayName: 'Path',
														values: [
															{
																displayName: 'Path',
																name: 'value',
																type: 'string',
																default: '',
																description: 'Path to media attachment',
															},
														],
													},
												],
											},
											{
												displayName: 'Chat ID',
												name: 'chatId',
												type: 'string',
												default: '',
												description: 'Telegram channel, Facebook Page or Pinterest board ID',
											},
											{
												displayName: 'Content',
												name: 'content',
												type: 'string',
												typeOptions: {
													rows: 5
												},
												default: '',
												description: 'Post content/text',
											},
											{
												displayName: 'Thumbnail Path',
												name: 'thumbnailPath',
												type: 'string',
												default: '',
												description: 'Path to thumbnail image',
											},
										],
									},
								],
							},
						],
					},
				],
			},
			// Post Schedule Fields, operation value `scheduleLight`
			{
				displayName: 'Schedule Mode',
				name: 'scheduleMode',
				type: 'options',
				options: [
					{
						name: 'Post Now',
						value: 'now',
					},
					{
						name: 'Schedule for Later',
						value: 'scheduled',
					},
				],
				default: 'scheduled',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
					},
				},
				description: 'Choose whether to post immediately or schedule for a specific time',
			},
			{
				displayName: 'Scheduled Time',
				name: 'scheduledTime',
				type: 'dateTime',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						scheduleMode: ['scheduled'],
					},
				},
				description: 'When to schedule the post. The time will be interpreted using the workflow timezone (see Workflow Settings).',
			},
			{
				displayName: 'Scheduled Time is interpreted using the Workflow Timezone (see Workflow Settings)',
				name: 'timezoneNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						scheduleMode: ['scheduled'],
					},
				},
			},
			{
				displayName: 'Social Media Account Name or ID',
				name: 'socialMediaAccount',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getAccounts',
				},
				default: '',
				required: true,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Platform',
				name: 'platform',
				type: 'hidden',
				default: '={{ $parameter.socialMediaAccount ? $parameter.socialMediaAccount.split("|")[0] : "" }}',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
					},
				},
			},
			// Dynamic fields for Instagram
			{
				displayName: 'Publication Type',
				name: 'publicationType',
				type: 'options',
				options: [
					{
						name: 'Feed',
						value: 'FEED',
					},
					{
						name: 'Reels',
						value: 'REELS',
					},
					{
						name: 'Story',
						value: 'STORY',
					},
				],
				default: 'FEED',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['INSTAGRAM'],
					},
				},
				description: 'Type of Instagram publication',
			},
			// Dynamic fields for Facebook
			{
				displayName: 'Publication Type',
				name: 'facebookPublicationType',
				type: 'options',
				options: [
					{
						name: 'Feed',
						value: 'FEED',
					},
					{
						name: 'Reels',
						value: 'REELS',
					},
					{
						name: 'Story',
						value: 'STORY',
					},
				],
				default: 'FEED',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['FACEBOOK', 'FACEBOOK_PAGE'],
					},
				},
				description: 'Type of Facebook publication',
			},
			// Dynamic fields for YouTube
			{
				displayName: 'Video Title',
				name: 'youtubeTitle',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['YOUTUBE'],
					},
				},
				description: 'Title for the YouTube video',
			},
			// Dynamic fields for TikTok
			{
				displayName: 'Title',
				name: 'tiktokTitle',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Title for the TikTok post',
			},
			// Dynamic fields for Threads
			{
				displayName: 'Topic Tag',
				name: 'threadsTopicTag',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['THREADS'],
					},
				},
				description: 'Optional topic tag for Threads post',
			},
			// Dynamic fields for LinkedIn. Public is the default because it is what the API does without the field.
			{
				displayName: 'Visibility',
				name: 'linkedinVisibility',
				type: 'options',
				options: [
					{
						name: 'Public',
						value: 'PUBLIC',
						description: 'Anyone on or off LinkedIn',
					},
					{
						name: 'Connections',
						value: 'CONNECTIONS',
						description: 'Only the account\'s 1st-degree connections',
					},
				],
				default: 'PUBLIC',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['LINKEDIN'],
					},
				},
				description: 'Who can see the LinkedIn post',
			},
			// Dynamic fields for Pinterest
			{
				displayName: 'Board Name or ID',
				name: 'pinterestBoard',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getConnectedChats',
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['PINTEREST'],
					},
				},
				description: 'Board to save the Pin to. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Pin Title',
				name: 'pinterestTitle',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['PINTEREST'],
					},
				},
				description: 'Optional title for the Pin, up to 100 characters. Content is used as the Pin description.',
			},
			{
				displayName: 'Destination Link',
				name: 'pinterestLink',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/product',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['PINTEREST'],
					},
				},
				description: 'Optional URL opened when someone clicks the Pin',
			},
			{
				displayName: 'Alt Text',
				name: 'pinterestAltText',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['PINTEREST'],
					},
				},
				description: 'Optional description of the image for people using screen readers',
			},
			{
				displayName: 'Board Section ID',
				name: 'pinterestBoardSectionId',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['PINTEREST'],
					},
				},
				description: 'Optional ID of a section within the board to save the Pin to',
			},
			// Dynamic dropdowns for Facebook Pages and Telegram Channels
			{
				displayName: 'Page Name or ID',
				name: 'facebookPage',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getConnectedChats',
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['FACEBOOK'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Channel Name or ID',
				name: 'telegramChannel',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getConnectedChats',
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TELEGRAM'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			// Dynamic fields for WhatsApp
			{
				displayName: 'A WhatsApp post sends an approved template to a contact list. Templates are created in WhatsApp Manager, contact lists on the PostPulse website.',
				name: 'whatsappNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
			},
			{
				displayName: 'Send From Number Name or ID',
				name: 'whatsappPhoneNumber',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getConnectedChats',
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Contact List Name or ID',
				name: 'whatsappContactList',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getWhatsAppContactLists',
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Template Name or ID',
				name: 'whatsappTemplate',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getWhatsAppTemplates',
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Header Variable',
				name: 'whatsappHeaderParameter',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
				description: 'Value of the variable in the template\'s text header, if it has one (up to 60 characters)',
			},
			{
				displayName: 'Body Variables',
				name: 'whatsappBodyParameters',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				default: {},
				placeholder: 'Add Variable',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
				description: 'A value for every variable in the template body',
				options: [
					{
						name: 'parameter',
						displayName: 'Variable',
						values: [
							{
								displayName: 'Key',
								name: 'key',
								type: 'string',
								default: '',
								placeholder: '1',
								description: 'Variable number (1, 2, ...) or, for templates with named variables, its name',
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
							},
						],
					},
				],
			},
			{
				displayName: 'Button URL Suffixes',
				name: 'whatsappButtonParameters',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				default: {},
				placeholder: 'Add Button',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
					},
				},
				description: 'The end of the URL of each template button with a dynamic URL',
				options: [
					{
						name: 'parameter',
						displayName: 'Button',
						values: [
							{
								displayName: 'Button Index',
								name: 'key',
								type: 'string',
								default: '',
								placeholder: '0',
								description: 'Position of the button in the template, starting from 0',
							},
							{
								displayName: 'URL Suffix',
								name: 'value',
								type: 'string',
								default: '',
							},
						],
					},
				],
			},
			{
				displayName: 'Video for Android',
				name: 'whatsappAndroidVideoCompat',
				type: 'options',
				options: [
					{
						name: 'Repack (Recommended)',
						value: 'REPACK',
						description: 'If the header video\'s index is at the end of the file, PostPulse moves it to the front without re-encoding, so WhatsApp on Android can play it',
					},
					{
						name: 'Send As Is',
						value: 'SEND_AS_IS',
						description: 'The video is sent unchanged; recipients on Android may not be able to play it',
					},
				],
				default: 'REPACK',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['WHATSAPP'],
						// Keep it last: only a WhatsApp template value (a string) reaches it. The template list marks a
						// video-header template with a "|VIDEO" suffix. The editor resolves an expression before this check,
						// so an expression shows the field when its value ends with "|VIDEO". Hidden, the node sends REPACK.
						whatsappTemplate: [{ _cnd: { endsWith: `|${WHATSAPP_VIDEO_HEADER}` } }],
					},
				},
				description: 'What to do if the header video\'s index (the MP4 moov box) is at the end of the file, where WhatsApp on Android can\'t play it',
			},
			{
				displayName: 'Content',
				name: 'content',
				type: 'string',
				typeOptions: {
					rows: 5
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
					},
					hide: {
						// The text of a WhatsApp post comes from its template
						platform: ['WHATSAPP'],
					},
				},
				description: 'Post content/text',
			},
			{
				displayName: 'Attachment Paths',
				name: 'attachmentPaths',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
					},
				},
				placeholder: 'user_uuid/uuid1.jpg, user_uuid/uuid2.mp4, user_uuid/uuid3.png',
				description: 'Comma-separated list of media attachment paths. With Publication Type Story, each path becomes its own story, in the order given, within one post. For WhatsApp, only the header image or video of a template that has one.',
			},
			{
				displayName: 'Privacy Level Name or ID',
				name: 'tiktokPrivacyLevel',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getTikTokPrivacyLevels',
					loadOptionsDependsOn: ['socialMediaAccount', 'tiktokDiscloseContent', 'tiktokBrandContent'],
				},
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Allow Comments',
				name: 'tiktokAllowComments',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Whether other TikTok users can comment on the post. Always off when comments are disabled in the account\'s TikTok app settings.',
			},
			{
				displayName: 'Allow Duet',
				name: 'tiktokAllowDuet',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Whether other TikTok users can make Duets with the post. Not applicable to photo posts. Always off when Duet is disabled in the account\'s TikTok app settings.',
			},
			{
				displayName: 'Allow Stitch',
				name: 'tiktokAllowStitch',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Whether other TikTok users can make Stitches with the post. Not applicable to photo posts. Always off when Stitch is disabled in the account\'s TikTok app settings.',
			},
			{
				displayName: 'Auto Add Music',
				name: 'tiktokAutoAddMusic',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Whether TikTok should automatically add recommended music to the post. Applies to photo posts only.',
			},
			{
				displayName: 'Disclose Content',
				name: 'tiktokDiscloseContent',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
					},
				},
				description: 'Whether the post promotes goods or services in exchange for something of value. It could promote yourself, a third party, or both.',
			},
			{
				displayName: 'Your Brand',
				name: 'tiktokBrandOrganic',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
					},
				},
				description: 'Whether you are promoting yourself or your own business. The post will be classified as Brand Organic.',
			},
			{
				displayName: 'Branded Content',
				name: 'tiktokBrandContent',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
					},
				},
				disabledOptions: {
					show: {
						tiktokPrivacyLevel: ['SELF_ONLY'],
					},
				},
				description: 'Whether you are promoting another brand or a third party. The post will be classified as Branded Content.',
			},
			{
				displayName: "Visibility for branded content can't be private",
				name: 'tiktokBrandedContentPrivacyNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
						tiktokPrivacyLevel: ['SELF_ONLY'],
					},
				},
			},
			{
				displayName: "Your photo/video will be labeled as 'Paid partnership'",
				name: 'tiktokPaidPartnershipNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
						tiktokBrandContent: [true],
					},
				},
			},
			{
				displayName: "Your photo/video will be labeled as 'Promotional content'",
				name: 'tiktokPromotionalContentNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
						tiktokBrandOrganic: [true],
					},
					hide: {
						tiktokBrandContent: [true],
					},
				},
			},
			// Optional parameters supported by Instagram and TikTok only
			{
				displayName: 'AI Content',
				name: 'aiContent',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['INSTAGRAM', 'TIKTOK'],
					},
				},
				description: 'Whether the content is generated or significantly edited with AI',
			},
			{
				displayName: 'By posting, you agree to TikTok\'s <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank">Music Usage Confirmation</a>',
				name: 'tiktokUsageConfirmationNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [false],
					},
				},
			},
			{
				displayName: 'By posting, you agree to TikTok\'s <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank">Music Usage Confirmation</a>',
				name: 'tiktokDisclosedUsageConfirmationNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
					},
					hide: {
						tiktokBrandContent: [true],
					},
				},
			},
			{
				displayName: 'By posting, you agree to TikTok\'s <a href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank">Branded Content Policy</a> and <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank">Music Usage Confirmation</a>',
				name: 'tiktokBrandedContentUsageConfirmationNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['scheduleLight'],
						platform: ['TIKTOK'],
						tiktokDiscloseContent: [true],
						tiktokBrandContent: [true],
					},
				},
			},
		],
	};

	methods = {
		loadOptions: {
			async getAccounts(this: ILoadOptionsFunctions) {
				const accounts = await makeApiRequest.call(this, 'GET', '/v1/accounts');
				return accounts.map((account: any) => ({
					// The display name tells apart accounts that share a username, e.g. WhatsApp Business accounts
					name: `${account.platform} - @${account.accountUsername}`
						+ (account.accountDisplayName && account.accountDisplayName !== account.accountUsername
							? ` (${account.accountDisplayName})`
							: ''),
					// Store both ID and platform in a pipe-separated format for easier matching
					value: `${account.platform}|${account.id}`,
				}));
			},
			async getConnectedChats(this: ILoadOptionsFunctions) {
				const socialMediaAccount = this.getNodeParameter('socialMediaAccount') as string;
				const accountId = parseInt(socialMediaAccount.split('|')[1], 10);

				const chats = await makeApiRequest.call(this, 'GET', `/v1/accounts/${accountId}/chats`);
				return chats.map((chat: any) => ({
					name: chat.title,
					value: chat.id,
				}));
			},
			async getWhatsAppAccounts(this: ILoadOptionsFunctions) {
				const accounts = await makeApiRequest.call(this, 'GET', '/v1/accounts');
				// All WhatsApp accounts share one username, so they are told apart by the WhatsApp Business account name
				return accounts
					.filter((account: any) => account.platform === 'WHATSAPP')
					.map((account: any) => ({
						name: account.accountDisplayName || account.accountUsername,
						value: account.id,
					}));
			},
			async getWhatsAppPosts(this: ILoadOptionsFunctions) {
				const accountId = Number(this.getNodeParameter('whatsappAccount', ''));
				if (!Number.isInteger(accountId) || accountId <= 0) {
					return [];
				}

				const toDate = new Date();
				const fromDate = new Date(toDate.getTime() - WHATSAPP_POSTS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
				const schedules = await makeApiRequest.call(this, 'GET', '/v1/posts', undefined, {
					fromDate: fromDate.toISOString(),
					toDate: toDate.toISOString(),
				});
				// The list is oldest first and has no post IDs: read the newest WhatsApp schedules one by one
				const whatsAppSchedules = (schedules as any[])
					.filter((schedule) => (schedule.platforms ?? []).includes('WHATSAPP'))
					.sort((a, b) => String(b.scheduledTime ?? '').localeCompare(String(a.scheduledTime ?? '')))
					.slice(0, MAX_WHATSAPP_SCHEDULES);
				const details = await Promise.all(
					whatsAppSchedules.map((schedule) => makeApiRequest.call(this, 'GET', `/v1/posts/${schedule.id}`)),
				);

				return details.flatMap((schedule: any, index: number) =>
					(schedule.publications ?? [])
						.filter((publication: any) => publication.socialMediaAccountId === accountId)
						.flatMap((publication: any) =>
							(publication.posts ?? []).map((post: any) => ({
								name: whatsAppPostLabel(
									schedule.scheduledTime,
									whatsAppSchedules[index].content || publication.platformSettingsNew?.templateName || '',
								),
								value: post.id,
								description: `Post ${post.id}, ${publication.status}`,
							})),
						),
				);
			},
			async getWhatsAppContactLists(this: ILoadOptionsFunctions) {
				const socialMediaAccount = this.getNodeParameter('socialMediaAccount') as string;
				const accountId = parseInt(socialMediaAccount.split('|')[1], 10);

				const lists = await makeApiRequest.call(this, 'GET', `/v1/accounts/${accountId}/whatsapp/contact-lists`);
				return lists.map((list: any) => ({
					name: `${list.name} (${list.contactCount} ${list.contactCount === 1 ? 'contact' : 'contacts'})`,
					value: list.id,
				}));
			},
			async getWhatsAppTemplates(this: ILoadOptionsFunctions) {
				const socialMediaAccount = this.getNodeParameter('socialMediaAccount') as string;
				const accountId = parseInt(socialMediaAccount.split('|')[1], 10);

				const templates = await makeApiRequest.call(this, 'GET', `/v1/accounts/${accountId}/whatsapp/templates`);
				// A template is identified by its name and language together. A video-header template gets a third part,
				// so that "Video for Android" can be shown only for it; other values keep the 0.2.13 form name|language.
				return templates
					.filter((template: any) => template.supported)
					.map((template: any) => ({
						name: `${template.name} (${template.language})`,
						value: template.headerFormat === WHATSAPP_VIDEO_HEADER
							? `${template.name}|${template.language}|${WHATSAPP_VIDEO_HEADER}`
							: `${template.name}|${template.language}`,
						description: template.bodyText,
					}));
			},
			async getTikTokPrivacyLevels(this: ILoadOptionsFunctions) {
				const socialMediaAccount = this.getNodeParameter('socialMediaAccount') as string;
				const [platform, accountIdStr] = socialMediaAccount.split('|');
				if (platform !== 'TIKTOK') {
					return [];
				}
				const accountId = parseInt(accountIdStr, 10);

				const creatorInfo = await fetchTikTokCreatorInfo.call(this, accountId);
				const privacyLevels = creatorInfo?.privacy_level_options ?? Object.keys(TIKTOK_PRIVACY_LEVEL_LABELS);
				// Branded content can't be private, so Only me is not offered while it is selected
				const isBrandedContent =
					this.getCurrentNodeParameter('tiktokDiscloseContent') === true &&
					this.getCurrentNodeParameter('tiktokBrandContent') === true;
				return privacyLevels
					.filter((level) => !(isBrandedContent && level === 'SELF_ONLY'))
					.map((level) => ({
						name: TIKTOK_PRIVACY_LEVEL_LABELS[level] ?? level,
						value: level,
					}));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const resource = this.getNodeParameter('resource', 0);
		const operation = this.getNodeParameter('operation', 0);

		for (let i = 0; i < items.length; i++) {
			try {
				let responseData: any;

				if (resource === 'account') {
					responseData = await executeAccountOperation.call(this, operation, i);
				} else if (resource === 'comment') {
					responseData = await executeCommentOperation.call(this, operation, i);
				} else if (resource === 'media') {
					responseData = await executeMediaOperation.call(this, operation, i);
				} else if (resource === 'post') {
					responseData = await executePostOperation.call(this, operation, i);
				}

				const executionData = this.helpers.constructExecutionMetaData(
					this.helpers.returnJsonArray(responseData),
					{ itemData: { item: i } },
				);

				returnData.push(...executionData);
			} catch (error) {
				if (this.continueOnFail()) {
					const executionErrorData = this.helpers.constructExecutionMetaData(
						this.helpers.returnJsonArray(toErrorOutput(error)),
						{ itemData: { item: i } },
					);
					returnData.push(...executionErrorData);
					continue;
				}
				// Keep NodeApiError as-is so its HTTP status code reaches the n8n UI
				throw error instanceof NodeApiError
					? error
					: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
