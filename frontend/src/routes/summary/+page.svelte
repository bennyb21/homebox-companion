<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	import AttachmentRecovery from '$lib/components/AttachmentRecovery.svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount, onDestroy } from 'svelte';
	import { tagStore } from '$lib/stores/tags.svelte';
	import { showToast } from '$lib/stores/ui.svelte';
	import { markSessionExpired } from '$lib/stores/auth.svelte';
	import { reviewIdentifier } from '$lib/services/reviewEditor.svelte';
	import { scanWorkflow } from '$lib/workflows/scan.svelte';
	import { createObjectUrlManager } from '$lib/utils/objectUrl';
	import { routeGuards } from '$lib/utils/routeGuard';
	import { getInitPromise } from '$lib/services/bootstrap';
	import type { ConfirmedItem } from '$lib/types';
	import Button from '$lib/components/Button.svelte';
	import StepIndicator from '$lib/components/StepIndicator.svelte';
	import StatusIcon from '$lib/components/StatusIcon.svelte';
	import AnalysisProgressBar from '$lib/components/AnalysisProgressBar.svelte';
	import AppContainer from '$lib/components/AppContainer.svelte';
	import DuplicateWarningIcon from '$lib/components/DuplicateWarningIcon.svelte';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import ImageIcon from '@lucide/svelte/icons/image';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import BarChart3 from '@lucide/svelte/icons/bar-chart-3';
	import Package from '@lucide/svelte/icons/package';
	import AlertCircle from '@lucide/svelte/icons/alert-circle';
	import Check from '@lucide/svelte/icons/check';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';

	// Get workflow reference
	const workflow = scanWorkflow;

	// Object URL manager for cleanup
	const urlManager = createObjectUrlManager();

	// Derived state from workflow
	const confirmedItems = $derived(workflow.state.confirmedItems);
	const locationPath = $derived(workflow.state.locationPath);
	const parentItemName = $derived(workflow.state.parentItemName);
	const itemStatuses = $derived(workflow.state.itemStatuses);
	const submissionProgress = $derived(workflow.state.submissionProgress);
	const submissionErrors = $derived(workflow.state.submissionErrors);

	// Local UI state
	let isSubmitting = $state(false);
	let scrollTimeout: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(scrollTimeout));

	// Calculate summary statistics
	const totalPhotos = $derived(
		confirmedItems.reduce((count, item) => {
			let photos = 0;
			// Custom thumbnail replaces original, so count as one primary image
			if (item.originalFile || item.customThumbnail) photos++;
			if (item.additionalImages) photos += item.additionalImages.length;
			return count + photos;
		}, 0)
	);

	function getTagName(tagId: string): string {
		const tag = tagStore.tags.find((t) => t.id === tagId);
		return tag?.name ?? tagId;
	}

	// Apply route guard
	onMount(async () => {
		// Wait for auth initialization to complete to avoid race conditions
		// where we check isAuthenticated before initializeAuth clears expired tokens
		await getInitPromise();

		if (!routeGuards.summary()) return;

		// Show toast if any items have potential duplicates
		const duplicateCount = confirmedItems.filter((item) => item.duplicate_match).length;
		if (duplicateCount > 0) {
			showToast(
				t(
					duplicateCount === 1
						? '{count} item may already exist in your inventory'
						: '{count} items may already exist in your inventory',
					{ count: duplicateCount }
				),
				'warning'
			);
		}
	});

	// Cleanup object URLs on component unmount
	onDestroy(() => urlManager.cleanup());

	function removeItem(index: number) {
		void workflow.removeConfirmedItem(index);
	}

	async function editItem(index: number, research = false) {
		if (isSubmitting) return;
		const status = itemStatuses[index];
		if (status && status !== 'pending' && status !== 'failed') return;
		if (research && Object.keys(itemStatuses).length > 0 && status !== 'failed') return;
		if (itemStatuses[index] === 'failed') {
			await workflow.editFailedItem(index);
		} else {
			await workflow.editConfirmedItem(index);
		}
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- Base path resolved above a fixed local fragment.
		goto(`${resolve('/review')}${research ? '#product-research' : ''}`);
	}

	function getThumbnail(
		item: Pick<ConfirmedItem, 'customThumbnail' | 'originalFile'>
	): string | null {
		if (item.customThumbnail) return item.customThumbnail;
		if (item.originalFile) return urlManager.getUrl(item.originalFile);
		return null;
	}

	// Sync object URLs when items change (cleanup removed files only)
	$effect(() => {
		const currentFiles = confirmedItems
			.map((item) => item.originalFile)
			.filter((f): f is File => f !== undefined);
		urlManager.sync(currentFiles);
	});

	async function submitAll() {
		if (confirmedItems.length === 0) {
			showToast(t('No items to submit'), 'warning');
			return;
		}

		isSubmitting = true;
		// Scroll to top of app
		clearTimeout(scrollTimeout);
		scrollTimeout = setTimeout(() => {
			window.scrollTo({ top: 0, behavior: 'smooth' });
		}, 100);
		const result = await workflow.submitAll();
		isSubmitting = false;

		if (result.sessionExpired) {
			// Token missing - trigger re-auth modal
			markSessionExpired();
			return;
		}

		// Show appropriate toast based on results
		if (result.failCount > 0 && result.successCount === 0 && result.partialSuccessCount === 0) {
			showToast(t('All items failed to create'), 'error');
		} else if (result.failCount > 0) {
			showToast(
				t('Created {p0} items, {p1} failed', {
					p0: result.successCount + result.partialSuccessCount,
					p1: result.failCount,
				}),
				'warning'
			);
		} else if (result.partialSuccessCount > 0) {
			showToast(
				`${result.partialSuccessCount} item(s) created with incomplete details or attachments`,
				'warning'
			);
			goto(resolve('/success'));
		} else if (result.success) {
			goto(resolve('/success'));
		}
	}

	async function retryFailed() {
		if (!workflow.hasFailedItems()) return;

		isSubmitting = true;
		const result = await workflow.retryFailed();
		isSubmitting = false;

		if (result.sessionExpired) {
			// Token missing - trigger re-auth modal
			markSessionExpired();
			return;
		}

		if (result.failCount > 0) {
			showToast(
				t('Retried: {p0} succeeded, {p1} still failing', {
					p0: result.successCount + result.partialSuccessCount,
					p1: result.failCount,
				}),
				'warning'
			);
		} else if (result.partialSuccessCount > 0) {
			showToast(
				t('Retry complete: {p0} item(s) need attention in Homebox', {
					p0: result.partialSuccessCount,
				}),
				'warning'
			);
			goto(resolve('/success'));
		} else if (result.success) {
			goto(resolve('/success'));
		}
	}

	function continueWithSuccessful() {
		// Don't reset here - let success page handle it so location is preserved for "Scan More"
		goto(resolve('/success'));
	}
</script>

<svelte:head>
	<title>{t('Review & Submit - Homebox Companion')}</title>
</svelte:head>

<AttachmentRecovery />

<div class="animate-in pb-28">
	<StepIndicator currentStep={4} compact />

	<h2 class="mb-1 text-h2 text-neutral-100">{t('Review & Submit')}</h2>
	<p class="sr-only sm:not-sr-only sm:mb-2 sm:text-body-sm sm:text-neutral-400">
		{t('Confirm items to add to your inventory')}
	</p>
	<div class="mb-3 flex flex-wrap items-center justify-between gap-2 text-body-sm text-neutral-400">
		{#if !workflow.captureLocked}
			<Button
				variant="secondary"
				size="sm"
				onclick={async () => {
					await workflow.backToCapture();
					await goto(resolve('/capture'));
				}}>{t('Back to Capture')}</Button
			>
		{/if}
		{#if locationPath}
			<div class="flex min-w-0 flex-wrap items-center gap-1 wrap-anywhere">
				<MapPin class="shrink-0" size={16} strokeWidth={1.5} />
				<span class="sr-only sm:not-sr-only">{t('Items will be added to:')}</span>
				<span class="font-semibold text-neutral-200">{locationPath}</span>
				{#if parentItemName}
					<span>{t('Inside:')}</span>
					<span class="font-semibold text-primary-400">{parentItemName}</span>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Submission progress bar -->
	{#if submissionProgress && isSubmitting}
		<div class="mb-4">
			<AnalysisProgressBar
				current={submissionProgress.current}
				total={submissionProgress.total}
				message={submissionProgress.message || t('Submitting...')}
			/>
		</div>
	{/if}

	{#if workflow.canUndoRemoval}
		<Button variant="secondary" onclick={() => workflow.undoRemoval()}>{t('Undo removal')}</Button>
	{/if}
	{#if confirmedItems.length === 0}
		<p class="my-4 text-body text-neutral-300">{t('No draft items remain.')}</p>
		<Button
			variant="secondary"
			onclick={async () => {
				await workflow.backToCapture();
				await goto(resolve('/capture'));
			}}>{t('Add photos')}</Button
		>
	{/if}
	<!-- Items list with improved cards -->
	<div class="mb-6 space-y-3">
		{#each confirmedItems as item, index (`${item.name}-${index}`)}
			{@const thumbnail = getThumbnail(item)}
			{@const identifier = reviewIdentifier(item)}
			<div
				class="flex items-start gap-2 rounded-xl border bg-neutral-900 p-3 shadow-md transition-all sm:gap-4 sm:p-4 {item.duplicate_match
					? 'border-warning-500/70 hover:border-warning-400'
					: 'border-neutral-700 hover:border-neutral-600'}"
			>
				<!-- Larger thumbnail -->
				{#if thumbnail}
					<div class="shrink-0 overflow-hidden rounded-lg bg-neutral-800 size-16 sm:size-20">
						<img src={thumbnail} alt={item.name} class="object-cover size-full" />
					</div>
				{:else}
					<div
						class="flex shrink-0 items-center justify-center rounded-lg bg-neutral-800 size-16 sm:size-20"
					>
						<ImageIcon class="text-neutral-600" size={32} strokeWidth={1} />
					</div>
				{/if}

				<div class="min-w-0 flex-1">
					<div class="mb-1 flex items-start justify-between gap-2">
						<div class="flex min-w-0 items-start gap-2">
							<h3 class="min-w-0 font-semibold text-neutral-100 wrap-anywhere">
								{item.name}
							</h3>
							{#if item.duplicate_match}
								<DuplicateWarningIcon match={item.duplicate_match} />
							{/if}
						</div>
						<span class="shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-caption text-neutral-400">
							×{item.quantity}
						</span>
					</div>
					{#if item.manufacturer || identifier || item.asset_id}
						<div class="mb-2 text-body-sm text-neutral-300 wrap-anywhere">
							{#if item.manufacturer}<span class="block">{item.manufacturer}</span>{/if}
							{#if identifier}<span class="block">{identifier.label}: {identifier.value}</span>{/if}
							{#if item.asset_id}<span class="block">{t('Asset ID')}: {item.asset_id}</span>
							{:else if item.serial_number && identifier?.field !== 'review-serial'}<span
									class="block">{t('Serial Number')}: {item.serial_number}</span
								>{/if}
						</div>
					{/if}
					{#if item.description}
						<p class="mb-2 line-clamp-2 text-body-sm text-neutral-400 wrap-anywhere">
							{item.description}
						</p>
					{/if}
					{#if item.tag_ids && item.tag_ids.length > 0}
						<div class="flex flex-wrap gap-1.5">
							{#each item.tag_ids.slice(0, 3) as tagId (tagId)}
								<span class="rounded-md bg-neutral-800 px-2 py-0.5 text-caption text-neutral-400">
									{getTagName(tagId)}
								</span>
							{/each}
							{#if item.tag_ids.length > 3}
								<span class="rounded-md bg-neutral-800 px-2 py-0.5 text-caption text-neutral-500">
									+{item.tag_ids.length - 3}
								</span>
							{/if}
						</div>
					{/if}
					{#if Object.keys(itemStatuses).length === 0 || itemStatuses[index] === 'failed'}
						<Button
							variant="secondary"
							size="sm"
							disabled={isSubmitting}
							onclick={() => editItem(index, true)}
						>
							{t('Research product data')}
						</Button>
					{/if}
				</div>

				<!-- Action buttons / status -->
				<div class="flex min-w-touch flex-col items-center justify-start gap-1">
					{#if itemStatuses[index] === 'failed'}
						<StatusIcon status="failed" />
						<button
							type="button"
							class="flex items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-primary-500/10 hover:text-primary-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500/50 size-11"
							aria-label={t('Edit failed item {p0}', { p0: item.name })}
							title={t('Edit failed item')}
							disabled={isSubmitting}
							onclick={() => editItem(index)}
						>
							<Pencil size={20} strokeWidth={1.5} />
						</button>
					{:else if itemStatuses[index] && itemStatuses[index] !== 'pending'}
						<!-- Show status icon during/after submission -->
						<StatusIcon status={itemStatuses[index]} />
					{:else}
						<button
							type="button"
							class="flex items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-primary-500/10 hover:text-primary-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500/50 size-11"
							aria-label={t('Edit item')}
							title={t('Edit item')}
							disabled={isSubmitting}
							onclick={() => editItem(index)}
						>
							<Pencil size={20} strokeWidth={1.5} />
						</button>
						<button
							type="button"
							class="hover:text-error-400 flex items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-error-500/10 focus:outline-hidden focus:ring-2 focus:ring-error-500/50 size-11"
							aria-label={t('Remove item')}
							title={t('Remove item')}
							disabled={isSubmitting}
							onclick={() => removeItem(index)}
						>
							<Trash2 size={20} strokeWidth={1.5} />
						</button>
					{/if}
				</div>
			</div>
		{/each}
	</div>

	<!-- Summary statistics card -->
	<div class="mb-6 rounded-xl border border-neutral-700 bg-neutral-900 p-4">
		<div class="mb-3 flex items-center gap-2">
			<BarChart3 class="text-neutral-400" size={16} strokeWidth={1.5} />
			<span class="text-body-sm font-medium text-neutral-300">{t('Summary')}</span>
		</div>
		<ul class="space-y-1.5 text-body-sm text-neutral-400">
			<li class="flex items-center gap-2">
				<Package class="text-neutral-500" size={16} strokeWidth={1.5} />
				{t(confirmedItems.length === 1 ? '{count} item' : '{count} items', {
					count: confirmedItems.length,
				})}
				{t('ready to submit')}
			</li>
			<li class="flex items-center gap-2">
				<ImageIcon class="text-neutral-500" size={16} strokeWidth={1.5} />
				{t(totalPhotos === 1 ? '{count} photo' : '{count} photos', { count: totalPhotos })}
				{t('will be uploaded')}
			</li>
		</ul>
	</div>

	<!-- Error details (shown when there are submission errors) -->
	{#if submissionErrors.length > 0}
		<div class="mb-6 rounded-xl border border-error-500/30 bg-error-500/10 p-4">
			<div class="flex items-start gap-3">
				<AlertCircle class="text-error-400 mt-0.5 shrink-0" size={20} strokeWidth={2} />
				<div class="min-w-0 flex-1">
					<h4 class="text-error-300 mb-2 text-body-sm font-semibold">
						{submissionErrors.length === 1
							? t('Error')
							: t('{p0} Errors', { p0: submissionErrors.length })}
						{t('occurred during submission')}
					</h4>
					<ul class="text-error-200/80 space-y-1.5 text-body-sm">
						{#each submissionErrors as error, i (i)}
							<li class="flex items-start gap-2">
								<span class="text-error-400 shrink-0">•</span>
								<span class="wrap-break-word">{error}</span>
							</li>
						{/each}
					</ul>
				</div>
			</div>
		</div>
	{/if}
</div>

<!-- Sticky Submit button at bottom - above navigation bar -->
<div
	class="bottom-nav-offset fixed z-40 border-t border-neutral-800 bg-neutral-950/95 p-4 backdrop-blur-lg inset-x-0"
>
	<AppContainer class="space-y-3">
		{#if Object.keys(workflow.state.itemStatuses).length === 0}
			<Button variant="primary" full size="lg" loading={isSubmitting} onclick={submitAll}>
				<Check size={20} strokeWidth={2} />
				<span>{t('Submit All Items (')}{confirmedItems.length})</span>
			</Button>
		{:else if workflow.hasFailedItems()}
			<Button variant="primary" full size="lg" loading={isSubmitting} onclick={retryFailed}>
				<RefreshCw size={20} strokeWidth={1.5} />
				<span>{t('Retry Failed Items')}</span>
			</Button>

			<Button variant="secondary" full disabled={isSubmitting} onclick={continueWithSuccessful}>
				<Check size={20} strokeWidth={1.5} />
				<span>{t('Continue with Successful Items')}</span>
			</Button>
		{/if}
	</AppContainer>
</div>
