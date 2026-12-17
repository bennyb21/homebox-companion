import { t } from '$lib/i18n/index.svelte';
import { SvelteMap } from 'svelte/reactivity';
import { vision } from '$lib/api/vision';
import { request as apiRequest } from '$lib/api/client';
import { authStore } from '$lib/stores/auth.svelte';
import { tagStore } from '$lib/stores/tags.svelte';
import { showToast } from '$lib/stores/ui.svelte';
import { workflowLogger as log } from '$lib/utils/logger';
import { fieldPreferences } from '$lib/api/settings';
import type { CapturedImage, DeepReadonly, ReviewItem } from '$lib/types';

/** Use the same identifier in review and summary. Never rewrite a template key or value. */
export function reviewIdentifier(editedItem: DeepReadonly<ReviewItem> | null) {
	const part = Object.entries(editedItem?.custom_fields ?? {}).find(
		([key, value]) =>
			/^(teilenummer|part[ _-]?number(?: \(oem\))?|mpn)$/i.test(key.trim()) && value.trim()
	);
	if (part) return { label: part[0], value: part[1], field: `review-cf-${part[0]}`, custom: true };
	if (editedItem?.model_number)
		return {
			label: t('Model Number'),
			value: editedItem.model_number,
			field: 'review-model',
			custom: false,
		};
	if (editedItem?.serial_number)
		return {
			label: t('Serial Number'),
			value: editedItem.serial_number,
			field: 'review-serial',
			custom: false,
		};
}

/** Make an independent form draft while preserving File identity for upload/cache checks. */
export function copyReviewItem(item: DeepReadonly<ReviewItem>): ReviewItem {
	return {
		...item,
		tag_ids: item.tag_ids ? [...item.tag_ids] : item.tag_ids,
		additionalImages: item.additionalImages ? [...item.additionalImages] : undefined,
		compressedAdditionalDataUrls: item.compressedAdditionalDataUrls
			? [...item.compressedAdditionalDataUrls]
			: undefined,
		thumbnailTransform: item.thumbnailTransform ? { ...item.thumbnailTransform } : undefined,
		custom_fields: item.custom_fields ? { ...item.custom_fields } : item.custom_fields,
		duplicate_match: item.duplicate_match ? { ...item.duplicate_match } : item.duplicate_match,
	};
}

/** Read the same native text defaults for both manual entry and a type change. */
async function profileDefaults(entityTypeId: string, signal: AbortSignal) {
	const profile = await apiRequest<{
		entity_type: { id: string };
		template: {
			id: string;
			fields: { name: string; type: string; textValue?: string }[];
		} | null;
	}>(`/capture-profiles/${encodeURIComponent(entityTypeId)}`, { signal });
	signal.throwIfAborted();
	const fields = profile.template?.fields ?? [];
	if (profile.entity_type.id !== entityTypeId || fields.some((field) => field.type !== 'text'))
		throw new Error(
			t('Unsupported profile: only native text fields are supported. Draft unchanged.')
		);
	const defaults = Object.fromEntries(fields.map((field) => [field.name, field.textValue ?? '']));
	if (Object.keys(defaults).length !== fields.length)
		throw new Error(t('Ambiguous duplicate template field names. Draft unchanged.'));
	return {
		entity_type_id: entityTypeId,
		template_id: profile.template?.id ?? null,
		custom_fields: defaults,
	};
}

/** Each missing group becomes one unnamed draft. Never resend photos or replace a successful detection. */
export async function prepareManualItems(
	images: CapturedImage[],
	existing: ReviewItem[],
	signal: AbortSignal
): Promise<ReviewItem[]> {
	const profiles = new SvelteMap<string, ReturnType<typeof profileDefaults>>();
	const tags = fieldPreferences
		.get(signal)
		.then(async ({ default_tag_id }) => {
			if (!default_tag_id || signal.aborted) return [];
			await tagStore.fetchTags();
			return tagStore.validateIds([default_tag_id]);
		})
		.catch(() => []); // Default tags are best effort, as for photo analysis.
	const groups = await Promise.all(
		images.map(async (image, sourceImageIndex) => {
			const detected = existing.filter((item) => item.sourceImageIndex === sourceImageIndex);
			if (detected.length) return detected;
			const type = image.entity_type_id;
			let profile;
			if (type && type !== '__auto__') {
				if (!profiles.has(type)) profiles.set(type, profileDefaults(type, signal));
				profile = await profiles.get(type)!;
				if (profile.template_id !== (image.template_id ?? null))
					throw new Error(t('Template changed. Select the item type again.'));
			}
			return [
				{
					...profile,
					name: '',
					quantity: 1,
					description: image.extraInstructions,
					asset_id: image.assetId,
					tag_ids: await tags,
					sourceImageIndex,
					originalFile: image.file,
					additionalImages: image.additionalFiles ?? [],
				},
			];
		})
	);
	return groups.flat();
}

/** Page-scoped correction requests; discarded responses cannot affect another review or account. */
export class ReviewEditor {
	private request: AbortController | null = null;
	private _isProcessing = $state(false);

	get isProcessing(): boolean {
		return this._isProcessing;
	}

	invalidate(): void {
		this.request?.abort();
		this.request = null;
		this._isProcessing = false;
	}

	async changeProfile(
		entityTypeId: string,
		isCurrent: () => boolean,
		currentFields: () => Readonly<Record<string, string>> | null | undefined,
		apply: (updates: Partial<ReviewItem>) => void
	): Promise<boolean> {
		if (this._isProcessing) return false;
		const controller = new AbortController();
		const scope = authStore.verifiedScope;
		const connection = authStore.connection;
		this.request = controller;
		this._isProcessing = true;
		const valid = () =>
			this.request === controller &&
			!controller.signal.aborted &&
			isCurrent() &&
			authStore.connection === connection &&
			authStore.verifiedScope?.contextId === scope?.contextId &&
			authStore.verifiedScope?.groupId === scope?.groupId;
		try {
			const profile = await profileDefaults(entityTypeId, controller.signal);
			if (!valid()) return false;
			apply({ ...profile, custom_fields: { ...profile.custom_fields, ...currentFields() } });
			showToast(
				t(
					'Type changed. Existing values are preserved, including fields outside the new template.'
				),
				'info'
			);
			return true;
		} catch (error) {
			if (valid())
				showToast(
					error instanceof Error
						? error.message
						: t('Could not change item type. Draft unchanged.'),
					'error'
				);
			return false;
		} finally {
			if (this.request === controller) {
				this.request = null;
				this._isProcessing = false;
			}
		}
	}

	async correct(
		item: DeepReadonly<ReviewItem>,
		image: File | undefined,
		prompt: string,
		isCurrent: () => boolean,
		apply: (updates: Partial<ReviewItem>) => void,
		currentTagIds: () => readonly string[] | null | undefined = () => item.tag_ids
	): Promise<boolean> {
		if (this._isProcessing) return false;
		if (item.entity_type_id || item.template_id) {
			showToast(
				'AI correction is unavailable for native profiles. Edit fields manually.',
				'warning'
			);
			return false;
		}
		if (!image) {
			showToast(t('Original image not found'), 'error');
			return false;
		}
		const request = new AbortController();
		const scope = authStore.verifiedScope;
		const connection = authStore.connection;
		const valid = () =>
			this.request === request &&
			!request.signal.aborted &&
			isCurrent() &&
			authStore.connection === connection &&
			authStore.verifiedScope?.contextId === scope?.contextId &&
			authStore.verifiedScope?.groupId === scope?.groupId;
		this.request = request;
		this._isProcessing = true;
		try {
			const response = await vision.correct(
				image,
				{
					name: item.name,
					quantity: item.quantity,
					description: item.description,
					manufacturer: item.manufacturer,
					model_number: item.model_number,
					serial_number: item.serial_number,
					purchase_price: item.purchase_price,
					purchase_from: item.purchase_from,
					notes: item.notes,
				},
				prompt,
				{ signal: request.signal }
			);
			if (!valid() || !response.items.length) return false;
			const corrected = response.items[0];
			// Suggestions may add tags, but correction never removes an explicit selection.
			// Only collection-verified metadata can authorize new suggested IDs.
			try {
				await tagStore.fetchTags();
			} catch {
				// Keep the draft intact when metadata is unavailable.
			}
			if (!valid()) return false;
			const suggestions = tagStore.fetched ? tagStore.validateIds(corrected.tag_ids) : [];
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- One-shot normalization, not reactive state
			const tagIds = [...new Set([...(currentTagIds() ?? []), ...suggestions])];
			apply({
				name: corrected.name,
				quantity: corrected.quantity,
				description: corrected.description ?? null,
				tag_ids: tagIds,
				manufacturer: corrected.manufacturer ?? null,
				model_number: corrected.model_number ?? null,
				serial_number: corrected.serial_number ?? null,
				purchase_price: corrected.purchase_price ?? null,
				purchase_from: corrected.purchase_from ?? null,
				notes: corrected.notes ?? null,
				...(corrected.custom_fields != null ? { custom_fields: corrected.custom_fields } : {}),
			});
			return true;
		} catch (error) {
			if (valid()) {
				log.error('AI correction failed:', error);
				showToast(error instanceof Error ? error.message : t('Correction failed'), 'error');
			}
			return false;
		} finally {
			if (this.request === request) {
				this.request = null;
				this._isProcessing = false;
			}
		}
	}
}
