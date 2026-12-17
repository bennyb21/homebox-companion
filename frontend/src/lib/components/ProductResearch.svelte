<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	import { onDestroy, onMount, untrack, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { ApiError, request } from '$lib/api/client';
	import Button from '$lib/components/Button.svelte';
	import DiagnosticDetails from '$lib/components/DiagnosticDetails.svelte';
	import ResearchProposals from '$lib/components/ResearchProposals.svelte';
	import ResearchSources from '$lib/components/ResearchSources.svelte';
	import ResearchNotice from '$lib/components/ResearchNotice.svelte';
	import { prepareProposals, researchSources, type PendingResearch } from '$lib/api/research';
	import ResearchProfileSummary from '$lib/components/ResearchProfileSummary.svelte';
	import { researchOutcome, type ResearchItemPatch } from '$lib/api/research';
	import { reviewIdentifier } from '$lib/services/reviewEditor.svelte';
	import { fileToDataUrl } from '$lib/services/serialize';
	import { createUuidV4 } from '$lib/utils/uuid';
	import type { DeepReadonly, ReviewItem } from '$lib/types';
	let {
		item,
		initial,
		onpending,
		onadopt,
	}: {
		item: DeepReadonly<ReviewItem>;
		initial?: PendingResearch;
		onpending: (reviewId: string, pending?: PendingResearch) => void;
		onadopt: (patch: Record<string, string>, itemPatch: ResearchItemPatch) => void;
	} = $props();
	type Review = PendingResearch['review'];
	// The parent keys this editor by reviewId. Restore only this item's original lookup.
	const restored = untrack(() =>
		initial?.reviewId === item.reviewId ? $state.snapshot(initial) : undefined
	);
	let enabled = $state(false);
	let busy = $state(false);
	let message = $state<import('$lib/i18n/messages').MessageKey | ''>('');
	let review = $state<Review | null>(restored?.review ?? null);
	let selected = $state<number[]>(restored?.selected ?? []);
	let controller: AbortController | null = null;
	let revision = restored?.revision ?? '';
	const fileIds = new WeakMap<File, string>();
	function fileId(file: File) {
		if (!fileIds.has(file)) fileIds.set(file, createUuidV4());
		return fileIds.get(file);
	}
	function snapshot() {
		return JSON.stringify([
			item.reviewId,
			item.entity_type_id,
			item.template_id,
			item.name,
			item.description,
			item.manufacturer,
			item.model_number,
			item.serial_number,
			item.custom_fields,
			item.originalFile && fileId(item.originalFile),
			item.additionalImages?.map(fileId),
			item.compressedDataUrl,
			item.compressedAdditionalDataUrls,
		]);
	}
	// File identities are local to this mount. Never make a stale result fresh on reload.
	let base = untrack(() => (restored && !restored.stale ? snapshot() : ''));
	const adoptedMessage =
		'Selected fields adopted into this draft. Saving remains a separate action.';
	const stale = $derived(!!review?.proposals.length && base !== snapshot());
	let statusElement: HTMLDivElement;
	export function showResult() {
		statusElement?.scrollIntoView({ block: 'start' });
	}
	export function actionState() {
		return { busy, count: review?.proposals.length ?? 0, selected: selected.length };
	}
	$effect(() => {
		const reviewId = item.reviewId;
		if (!reviewId) return;
		const pending = review?.proposals.length
			? {
					reviewId,
					revision,
					review: $state.snapshot(review),
					selected: [...selected],
					stale,
				}
			: undefined;
		untrack(() => onpending(reviewId, pending));
	});
	export function discardSuggestions() {
		if (review && !busy) cancel();
	}
	function cancel() {
		const wasBusy = busy;
		controller?.abort();
		controller = null;
		busy = false;
		review = null;
		message = wasBusy
			? 'Suggestions discarded. An already dispatched request may still cost money.'
			: 'Suggestions discarded.';
	}
	onDestroy(() => controller?.abort());
	onMount(() => {
		const active = new AbortController();
		controller = active;
		void request<{ enabled: boolean }>('/research/capabilities', { signal: active.signal })
			.then((result) => {
				if (!active.signal.aborted) enabled = result.enabled;
			})
			.catch(() => {
				if (!active.signal.aborted) message = 'Research unavailable. Save remains available.';
			});
	});
	async function lookup() {
		if (busy || !enabled || review?.proposals.length) return;
		busy = true;
		review = null;
		selected = [];
		message = '';
		base = snapshot();
		revision = createUuidV4();
		controller?.abort();
		const active = new AbortController();
		controller = active;
		try {
			const primary = item.originalFile
				? await fileToDataUrl(item.originalFile)
				: item.compressedDataUrl;
			const additional = item.additionalImages?.length
				? await Promise.all(item.additionalImages.map(fileToDataUrl))
				: [...(item.compressedAdditionalDataUrls || [])];
			if (active.signal.aborted || base !== snapshot()) {
				message = 'Draft changed; research was not sent.';
				return;
			}
			const result = await request<Review>('/research/lookups', {
				method: 'POST',
				signal: active.signal,
				skipAuthRetry: true,
				body: JSON.stringify({
					draft_id: item.reviewId,
					revision,
					entity_type_id: item.entity_type_id,
					template_id: item.template_id,
					context: {
						title: item.name || '',
						description: item.description || '',
						manufacturer: item.manufacturer || '',
						model_number: item.model_number || '',
						serial_number: item.serial_number || '',
						technical_fields: item.custom_fields || {},
						images: [...(primary ? [primary] : []), ...additional],
					},
					current_values: item.custom_fields || {},
				}),
			});
			if (active.signal.aborted || base !== snapshot()) {
				message = 'Draft changed; research was not applied.';
				return;
			}
			review = {
				id: result.id,
				receipt: result.receipt,
				result: result.result,
				proposals: prepareProposals(result.proposals),
			};
		} catch {
			if (!active.signal.aborted)
				message =
					'Research failed or outcome unknown. Save remains available; do not blindly repeat a paid request.';
		} finally {
			if (controller === active) {
				busy = false;
				controller = null;
				// Remove the cancel button before positioning the result below the fixed header.
				await tick();
				showResult();
			}
		}
	}
	export async function adopt() {
		if (!review || busy || !selected.length) return;
		if (snapshot() !== base) {
			showResult();
			return;
		}
		busy = true;
		const active = new AbortController();
		controller = active;
		try {
			const result = await request<{
				patch: Record<string, string>;
				item_patch: ResearchItemPatch;
			}>(`/research/lookups/${review.id}/apply`, {
				method: 'POST',
				signal: active.signal,
				skipAuthRetry: true,
				body: JSON.stringify({
					draft_id: item.reviewId,
					revision,
					receipt: review.receipt,
					selected,
					edits: Object.fromEntries(selected.map((i) => [String(i), review!.proposals[i].value])),
					current_values: item.custom_fields || {},
				}),
			});
			if (!active.signal.aborted && snapshot() === base) {
				onadopt(result.patch, result.item_patch);
				review = null;
				message = adoptedMessage;
			} else if (!active.signal.aborted) {
				message = 'Draft changed; compare again before adoption.';
			}
		} catch (error) {
			if (!active.signal.aborted)
				message =
					error instanceof ApiError && error.status === 409
						? 'Draft or template changed. Compare the suggestions before continuing.'
						: 'Could not adopt suggestions. Your edits are still available.';
		} finally {
			if (controller === active) {
				busy = false;
				controller = null;
				await tick();
				showResult();
			}
		}
	}
</script>

<div id="product-research" class="space-y-3">
	<ResearchNotice />
	{#if review?.proposals.length}
		<Button variant="secondary" size="sm" type="button" onclick={showResult}
			>{t('View suggestions')}</Button
		>
	{:else}
		<Button
			variant="secondary"
			size="sm"
			type="button"
			disabled={!enabled || !item.template_id || busy}
			onclick={lookup}>{t('Research this item')}</Button
		>
	{/if}
	{#if !enabled}<p>
			{t('Research is disabled or unavailable. Capture and save remain available.')}
		</p>{/if}
	{#if !item.template_id}<p>
			{t('Select a supported native text template to adopt research fields.')}
		</p>{/if}
	<ResearchProfileSummary />
	<a
		class="inline-flex min-h-touch items-center text-body-sm text-primary-300 underline"
		href={resolve('/research')}>{t('Review saved research jobs')}</a
	>
	{#if busy && !review}<Button variant="secondary" size="sm" type="button" onclick={cancel}
			>{t('Cancel research')}</Button
		>{/if}
	<div bind:this={statusElement} class="scroll-mt-16 wrap-anywhere md:scroll-mt-24">
		{#if (review?.proposals.length && !stale) || message === adoptedMessage}
			{@const identifier = reviewIdentifier(item)}
			<h3 class="font-semibold text-neutral-100">{item.name}</h3>
			{#if identifier}<p class="text-body-sm text-primary-300">
					{identifier.label}: {identifier.value}
				</p>{/if}
		{/if}
		<p role="status" class="text-body-sm {stale ? 'text-warning-300' : 'text-neutral-200'}">
			{stale
				? t('Draft changed; compare again before adoption.')
				: message
					? t(message)
					: review
						? researchOutcome(review.result.status, review.result.diagnostic)
						: ''}
		</p>
	</div>
	{#if review?.result.diagnostic && review.result.status !== 'matched'}<DiagnosticDetails
			diagnostic={review.result.diagnostic}
		/>{/if}
	{#if review}
		{#if review.result.ambiguity}<p class="wrap-anywhere text-warning-300">
				{review.result.ambiguity}
			</p>{/if}
		<ResearchProposals bind:proposals={review.proposals} bind:selected disabled={busy} />
		<ResearchSources sources={researchSources(review.result, review.proposals)} />
		{#if !review.proposals.length}
			<Button
				variant="secondary"
				size="sm"
				type="button"
				disabled={busy}
				onclick={discardSuggestions}>{t('Discard suggestions')}</Button
			>
		{/if}
	{/if}
</div>
