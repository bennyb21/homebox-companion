<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	import { onNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount, onDestroy, untrack, tick } from 'svelte';
	import {
		ReviewEditor,
		copyReviewItem,
		reviewIdentifier,
	} from '$lib/services/reviewEditor.svelte';
	import { getConfig } from '$lib/api/settings';
	import { showToast } from '$lib/stores/ui.svelte';
	import { scanWorkflow } from '$lib/workflows/scan.svelte';
	import { prepareReviewItem } from '$lib/workflows/prepare-review-item';
	import { createObjectUrlManager } from '$lib/utils/objectUrl';
	import { routeGuards } from '$lib/utils/routeGuard';
	import { getInitPromise } from '$lib/services/bootstrap';
	import type { DeepReadonly, ReviewItem } from '$lib/types';
	import CaptureProfileSelector from '$lib/components/CaptureProfileSelector.svelte';
	import ProductResearch from '$lib/components/ProductResearch.svelte';
	import Button from '$lib/components/Button.svelte';
	import StepIndicator from '$lib/components/StepIndicator.svelte';
	import ThumbnailEditor from '$lib/components/ThumbnailEditor.svelte';
	import {
		ItemCoreFields,
		ItemExtendedFields,
		ItemCustomFields,
		TagSelector,
		AssetIdInput,
	} from '$lib/components/form';
	import AppContainer from '$lib/components/AppContainer.svelte';
	import ImagesPanel from '$lib/components/ImagesPanel.svelte';
	import AiCorrectionPanel from '$lib/components/AiCorrectionPanel.svelte';
	import BackLink from '$lib/components/BackLink.svelte';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import DuplicateWarningIcon from '$lib/components/DuplicateWarningIcon.svelte';
	import InfoTooltip from '$lib/components/InfoTooltip.svelte';
	import { workflowLogger as log } from '$lib/utils/logger';
	import { longpress } from '$lib/actions/longpress';
	import { modalDialog } from '$lib/actions/dialog';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import Maximize from '@lucide/svelte/icons/maximize-2';
	import X from '@lucide/svelte/icons/x';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import ImageIcon from '@lucide/svelte/icons/image';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronsRight from '@lucide/svelte/icons/chevrons-right';
	import Check from '@lucide/svelte/icons/check';

	// Capture limits (loaded from config, with safe defaults)
	let maxImages = $state(30);
	let maxFileSizeMb = $state(10);

	// Get workflow reference
	const workflow = scanWorkflow;
	let research = $state<ReturnType<typeof ProductResearch>>();
	const researchAction = $derived(research?.actionState());

	onNavigate(async ({ to }) => {
		if (!to || to.url.pathname === resolve('/review')) return;
		if (workflow.isEditingFailedItem) await workflow.cancelFailedItemEdit();
		else await workflow.persistAsync();
	});

	// Consume errors where they occur so navigation cannot surface a stale validation failure.
	$effect(() => {
		if (workflow.state.error) {
			showToast(workflow.state.error, 'error');
			workflow.clearError();
		}
	});

	// Object URL manager for cleanup
	const urlManager = createObjectUrlManager();

	// Derived state from workflow
	const detectedItems = $derived(workflow.state.detectedItems);
	const currentIndex = $derived(workflow.state.currentReviewIndex);
	const currentItem = $derived(workflow.currentItem);
	const images = $derived(workflow.state.images);

	// Local UI state
	const editedItem = $derived(workflow.activeReviewDraft);
	let showExtendedFields = $state(false);
	let showCustomFields = $state(false);
	let showImagesPanel = $state(false);
	let showAiCorrection = $state(false);
	let showThumbnailEditor = $state(false);
	let previewOpen = $state(false);
	const destination = $derived(workflow.state.locationPath || workflow.state.locationName);
	const identifier = $derived(reviewIdentifier(editedItem));
	async function editIdentifier() {
		if (!identifier) return;
		const { field, custom } = identifier;
		if (custom) showCustomFields = true;
		else showExtendedFields = true;
		await tick();
		const input = document.getElementById(field);
		input?.focus({ preventScroll: true });
		input?.scrollIntoView({ block: 'center' });
	}
	const editor = new ReviewEditor();
	let isAdvancing = $state(false);
	const isProcessing = $derived(editor.isProcessing || isAdvancing);
	const canGoBack = $derived(
		currentIndex > 0 &&
			!workflow.isEditingFailedItem &&
			!researchAction?.busy &&
			!researchAction?.count
	);
	const allImages = $derived([
		...(editedItem?.originalFile ? [editedItem.originalFile] : []),
		...(editedItem?.additionalImages ?? []),
	]);
	let showConfirmAllDialog = $state(false);

	// Track original images to detect modifications (for invalidating compressed URLs)
	let originalImages: readonly File[] = [];

	// Check if item has any extended field data
	function hasExtendedFieldData(item: DeepReadonly<ReviewItem> | null): boolean {
		if (!item) return false;
		return !!(
			item.manufacturer ||
			item.model_number ||
			item.serial_number ||
			item.purchase_price ||
			item.purchase_from ||
			item.notes
		);
	}

	// Check if item has any custom field data
	function hasCustomFieldData(item: DeepReadonly<ReviewItem> | null): boolean {
		if (!item?.custom_fields) return false;
		return Object.keys(item.custom_fields).length > 0;
	}

	// Identity defines the editor reset boundary, never each autosaved field update.
	$effect(() => {
		const identity = currentItem?.reviewId;
		void identity;
		untrack(() => {
			editor.invalidate();
			if (currentItem) {
				workflow.beginReviewDraft();
				// Build unified images array: original first, then additional
				const imageArray = [
					...(editedItem?.originalFile ? [editedItem.originalFile] : []),
					...(editedItem?.additionalImages || []),
				];
				originalImages = [...imageArray];
				showExtendedFields = hasExtendedFieldData(editedItem);
				showCustomFields = hasCustomFieldData(editedItem);
				showImagesPanel = false;
				previewOpen = false;
				showAiCorrection = false;
			}
		});
	});

	// Accordion behavior: when one panel opens, close the others
	function toggleExtendedFields() {
		showExtendedFields = !showExtendedFields;
		if (showExtendedFields) {
			showCustomFields = false;
			showImagesPanel = false;
			showAiCorrection = false;
		}
	}

	function toggleCustomFields() {
		showCustomFields = !showCustomFields;
		if (showCustomFields) {
			showExtendedFields = false;
			showImagesPanel = false;
			showAiCorrection = false;
		}
	}

	function toggleImagesPanel() {
		showImagesPanel = !showImagesPanel;
		if (showImagesPanel) {
			showExtendedFields = false;
			showCustomFields = false;
			showAiCorrection = false;
		}
	}

	function toggleAiCorrection() {
		showAiCorrection = !showAiCorrection;
		if (showAiCorrection) {
			showExtendedFields = false;
			showCustomFields = false;
			showImagesPanel = false;
		}
	}

	// Apply route guard
	onMount(async () => {
		// Wait for auth initialization to complete to avoid race conditions
		// where we check isAuthenticated before initializeAuth clears expired tokens
		await getInitPromise();

		if (!routeGuards.review()) return;

		// Load capture limits from config
		try {
			const config = await getConfig();
			maxImages = config.capture_max_images;
			maxFileSizeMb = config.capture_max_file_size_mb;
		} catch (error) {
			log.warn('Failed to load capture config, using defaults', error);
		}
	});

	// Cleanup on component unmount
	onDestroy(() => {
		editor.invalidate();
		urlManager.cleanup();
	});

	async function goBack() {
		if (workflow.isEditingFailedItem) {
			await workflow.cancelFailedItemEdit();
			goto(resolve('/summary'));
			return;
		}
		await workflow.backToCapture();
		goto(resolve('/capture'));
	}

	async function moveReview(action: 'previous' | 'skip' | 'confirm') {
		if (!editedItem || isProcessing || researchAction?.busy || researchAction?.count) return;
		const identity = editedItem.reviewId;
		isAdvancing = true;
		try {
			if (action === 'previous') await workflow.previousItem();
			else if (action === 'skip') await workflow.skipItem();
			else await workflow.confirmItem(copyReviewItem(editedItem));
			if (workflow.state.status === 'confirming') await goto(resolve('/summary'));
			else if (workflow.state.status === 'capturing') await goto(resolve('/capture'));
			else if (currentItem?.reviewId !== identity) {
				await tick();
				window.scrollTo({ top: 0, behavior: 'instant' });
			}
		} finally {
			isAdvancing = false;
		}
	}

	function handleLongPressConfirm() {
		if (workflow.isEditingFailedItem) return;
		showConfirmAllDialog = true;
	}

	async function handleConfirmAll() {
		// Prepare the current item with any user edits
		const preparedItem = editedItem ? copyReviewItem(editedItem) : undefined;

		// Use the workflow method that handles confirming all items including the current one
		await workflow.confirmAllRemainingItems(preparedItem);
		showConfirmAllDialog = false;

		// Validation can leave the workflow in review.
		if (workflow.state.status === 'confirming') goto(resolve('/summary'));
	}

	// Calculate remaining items count for dialog
	const remainingCount = $derived(detectedItems.length - currentIndex);

	function toggleTag(tagId: string) {
		if (!editedItem) return;

		const currentTags = editedItem.tag_ids || [];
		if (currentTags.includes(tagId)) {
			workflow.updateReviewDraft({ tag_ids: currentTags.filter((id) => id !== tagId) });
		} else {
			workflow.updateReviewDraft({ tag_ids: [...currentTags, tagId] });
		}
	}

	/** Handle asset ID changes */
	function handleAssetIdChange(value: string | null) {
		if (!editedItem) return;
		workflow.updateReviewDraft({ asset_id: value });
	}

	async function handleAiCorrection(correctionPrompt: string) {
		if (!editedItem) return false;
		const reviewedItemId = currentItem?.reviewId;
		const corrected = await editor.correct(
			editedItem,
			images[editedItem.sourceImageIndex]?.file,
			correctionPrompt,
			() => workflow.currentItem?.reviewId === reviewedItemId,
			(updates) => {
				workflow.updateReviewDraft(updates, reviewedItemId);
			},
			() => editedItem?.tag_ids
		);
		if (corrected) showAiCorrection = false;
		return corrected;
	}

	function setReviewImages(images: File[]) {
		if (editedItem)
			workflow.updateReviewDraft(
				prepareReviewItem(copyReviewItem(editedItem), images, originalImages)
			);
	}

	// Derived images with data URLs for thumbnail editor
	const availableImages = $derived(
		allImages.map((file) => ({
			file,
			dataUrl: urlManager.getUrl(file),
		}))
	);

	// Open thumbnail editor
	function openThumbnailEditor() {
		if (!editedItem) return;
		showThumbnailEditor = true;
	}

	// Handle thumbnail save from editor
	function handleThumbnailSave(
		dataUrl: string,
		sourceImageIndex: number,
		transform: import('$lib/types').ThumbnailTransform
	) {
		if (!editedItem) return;

		workflow.updateReviewDraft({ customThumbnail: dataUrl, thumbnailTransform: transform });

		// If thumbnail was created from a non-primary image, reorder so it becomes primary
		if (sourceImageIndex > 0 && sourceImageIndex < allImages.length) {
			const selectedImage = allImages[sourceImageIndex];
			const reorderedImages = [
				selectedImage,
				...allImages.slice(0, sourceImageIndex),
				...allImages.slice(sourceImageIndex + 1),
			];
			setReviewImages(reorderedImages);
			// Update transform's sourceImageIndex since we reordered
			workflow.updateReviewDraft({ thumbnailTransform: { ...transform, sourceImageIndex: 0 } });
		}

		showThumbnailEditor = false;
	}

	// Derived display thumbnail - custom takes precedence, then first image
	const displayThumbnail = $derived.by(() => {
		if (!editedItem) return null;
		if (editedItem.customThumbnail) return editedItem.customThumbnail;
		if (allImages.length > 0) return urlManager.getUrl(allImages[0]);
		return null;
	});

	// Sync object URLs when images change (cleanup removed files only)
	$effect(() => {
		urlManager.sync(allImages);
	});
</script>

<svelte:head>
	<title>{t('Review Items - Homebox Companion')}</title>
</svelte:head>

<div class="animate-in pb-32">
	<StepIndicator currentStep={3} compact />

	<h2 class="sr-only md:not-sr-only md:mb-2 md:text-h2 md:text-neutral-100">{t('Review Items')}</h2>
	<div
		class="flex items-start justify-between gap-2 {workflow.saveState === 'error'
			? 'mb-3 flex-wrap'
			: ''}"
	>
		<BackLink
			href={workflow.isEditingFailedItem ? '/summary' : '/capture'}
			label={workflow.isEditingFailedItem ? t('Back to Summary') : t('Back to Capture')}
			onclick={goBack}
			disabled={isProcessing}
		/>

		{#if !workflow.isEditingFailedItem}
			<p
				class="mb-3 min-w-0 pt-1 text-right text-caption text-neutral-400"
				role="status"
				aria-live="polite"
			>
				{workflow.saveState === 'saving'
					? t('Saving…')
					: workflow.saveState === 'saved'
						? t('Saved')
						: t('Unable to save. Keep this page open and retry.')}
			</p>
			{#if workflow.saveState === 'error'}
				<Button variant="secondary" onclick={() => workflow.persistAsync()}
					>{t('Retry save')}</Button
				>
			{/if}
		{/if}
	</div>
	{#if editedItem}
		{@const thumbnail = displayThumbnail}

		<div
			class="mb-4 rounded-2xl border border-neutral-700 bg-neutral-900 p-3 shadow-md md:grid md:grid-cols-[2fr_3fr] md:items-start md:gap-5 md:p-4"
		>
			<div
				class="mb-3 flex min-w-0 items-center gap-3 md:sticky md:top-24 md:mb-0 md:flex-col md:items-stretch"
			>
				{#if thumbnail}
					<button
						type="button"
						class="relative shrink-0 overflow-hidden rounded-xl bg-neutral-800 size-20 focus-visible:ring-2 focus-visible:ring-primary-400 md:aspect-square md:size-auto"
						aria-label={t('View fullscreen')}
						onclick={() => (previewOpen = true)}
					>
						<img src={thumbnail} alt={editedItem.name} class="object-contain size-full" />
						<span class="absolute bottom-1 right-1 rounded bg-neutral-950/80 p-1 text-neutral-100"
							><Maximize size={16} /></span
						>
						{#if editedItem.customThumbnail}<span
								class="absolute left-0 top-0 rounded bg-primary-600/90 px-1 text-caption text-neutral-100"
								>{t('Custom')}</span
							>{/if}
					</button>
					{#if previewOpen}
						<dialog
							use:modalDialog
							aria-label={t('View fullscreen')}
							class="fixed inset-0 m-0 flex max-h-none max-w-none flex-col items-center bg-neutral-950 p-3 size-full"
							oncancel={() => (previewOpen = false)}
						>
							<button
								class="flex min-h-touch items-center gap-2 self-end rounded-lg px-3 text-body-sm text-neutral-100 hover:bg-neutral-800"
								type="button"
								onclick={() => (previewOpen = false)}><X size={20} />{t('Close')}</button
							>
							<img
								class="min-h-0 w-full flex-1 object-contain"
								src={thumbnail}
								alt={editedItem.name}
							/>
						</dialog>
					{/if}
				{:else}
					<div class="flex items-center gap-2 text-caption text-neutral-400">
						<ImageIcon size={20} />{t('No image available')}
					</div>
				{/if}
				<div class="min-w-0 text-body-sm wrap-anywhere">
					{#if destination}
						<div class="flex items-start gap-1.5 text-neutral-300">
							<MapPin class="mt-0.5 shrink-0 text-primary-400" size={16} /><span class="sr-only"
								>{t('Location:')}</span
							><span>{destination}</span>
						</div>
						{#if workflow.state.parentItemName}<p class="ml-5 font-medium text-neutral-200">
								{workflow.state.parentItemName}
							</p>{/if}
					{/if}
					{#if identifier}
						<button
							type="button"
							class="mt-1 flex min-h-touch w-full flex-col items-start justify-center rounded text-left hover:underline"
							onclick={editIdentifier}
							><span class="text-caption text-neutral-400">{identifier.label}</span><span
								class="font-semibold text-primary-300">{identifier.value}</span
							></button
						>
					{/if}
				</div>
				{#if thumbnail}
					<button
						type="button"
						class="ml-auto flex min-h-touch min-w-touch shrink-0 items-center justify-center gap-2 rounded-lg border border-neutral-700 text-body-sm text-neutral-200 hover:bg-neutral-800 md:ml-0"
						onclick={openThumbnailEditor}
						aria-label={t('Edit thumbnail image')}
						title={t('Edit thumbnail image')}
					>
						<SquarePen size={18} /><span class="hidden md:inline">{t('Edit Thumbnail')}</span
						></button
					>
				{/if}
			</div>
			<div class="min-w-0 space-y-4">
				<!-- Duplicate warning banner -->
				{#if editedItem.duplicate_match}
					<div
						class="flex items-center gap-3 rounded-lg border border-warning-500/30 bg-warning-500/10 p-3"
					>
						<DuplicateWarningIcon match={editedItem.duplicate_match} />
						<div class="text-body-sm">
							<p class="font-medium text-warning-300">{t('Possible Duplicate')}</p>
							<p class="text-warning-200/80">
								{t('This item may already exist in your inventory')}
							</p>
							<p class="mt-0.5 text-caption text-warning-200/60">
								{t('Serial number "')}{editedItem.duplicate_match.serial_number}{t(
									'" found in "'
								)}{editedItem.duplicate_match.item_name}"
							</p>
						</div>
					</div>
				{/if}

				<!-- Core fields: name, quantity, description -->
				<ItemCoreFields
					bind:name={() => editedItem!.name, (name) => workflow.updateReviewDraft({ name })}
					bind:quantity={
						() => editedItem!.quantity, (quantity) => workflow.updateReviewDraft({ quantity })
					}
					bind:description={
						() => editedItem!.description,
						(description) => workflow.updateReviewDraft({ description })
					}
					idPrefix="review"
					>{#snippet itemType()}<CaptureProfileSelector
							value={editedItem.entity_type_id}
							disabled={isProcessing}
							reviewOnly
							onChange={(entityTypeId) => {
								if (!entityTypeId) return;
								const identity = editedItem.reviewId;
								void editor.changeProfile(
									entityTypeId,
									() => workflow.activeReviewDraft?.reviewId === identity,
									() => workflow.activeReviewDraft?.custom_fields,
									(updates) => {
										workflow.updateReviewDraft(updates, identity);
										showCustomFields = true;
										showExtendedFields = false;
										showAiCorrection = false;
									}
								);
							}}
						/>
					{/snippet}</ItemCoreFields
				>

				{#key editedItem.reviewId}
					<ProductResearch
						bind:this={research}
						initial={workflow.pendingResearch}
						onpending={(reviewId, pending) => workflow.updateResearchDraft(reviewId, pending)}
						item={editedItem}
						onadopt={(patch, itemPatch) => {
							workflow.updateReviewDraft({
								...itemPatch,
								custom_fields: { ...editedItem.custom_fields, ...patch },
							});
							showCustomFields = true;
							if (itemPatch.manufacturer !== undefined || itemPatch.model_number !== undefined)
								showExtendedFields = true;
						}}
					/>
				{/key}
				{#if editedItem.entity_type_id || editedItem.template_id}
					<details class="text-caption text-neutral-400">
						<summary class="min-h-touch cursor-pointer py-3">{t('About native templates')}</summary>
						<p class="text-caption text-neutral-400">
							{t(
								'AI correction and merge are unavailable for native profiles. Edit fields manually. Type changes preserve existing fields as additional fields.'
							)}
						</p>
					</details>
				{/if}
				<!-- Asset ID field -->
				<AssetIdInput
					identity={currentItem}
					value={editedItem.asset_id ?? null}
					onChange={handleAssetIdChange}
				/>

				<!-- Tags with chip selection -->
				<TagSelector selectedIds={[...(editedItem.tag_ids ?? [])]} onToggle={toggleTag} />

				<!-- Extended fields panel -->
				<ItemExtendedFields
					bind:manufacturer={
						() => editedItem!.manufacturer,
						(manufacturer) => workflow.updateReviewDraft({ manufacturer })
					}
					bind:modelNumber={
						() => editedItem!.model_number,
						(model_number) => workflow.updateReviewDraft({ model_number })
					}
					bind:serialNumber={
						() => editedItem!.serial_number,
						(serial_number) => workflow.updateReviewDraft({ serial_number })
					}
					bind:purchasePrice={
						() => editedItem!.purchase_price,
						(purchase_price) => workflow.updateReviewDraft({ purchase_price })
					}
					bind:purchaseFrom={
						() => editedItem!.purchase_from,
						(purchase_from) => workflow.updateReviewDraft({ purchase_from })
					}
					bind:notes={() => editedItem!.notes, (notes) => workflow.updateReviewDraft({ notes })}
					expanded={showExtendedFields}
					onToggle={toggleExtendedFields}
					idPrefix="review"
				/>

				<!-- Custom fields panel (only when custom fields are configured) -->
				{#if editedItem.custom_fields && Object.keys(editedItem.custom_fields).length > 0}
					<ItemCustomFields
						bind:customFields={
							() => editedItem!.custom_fields!,
							(custom_fields) => workflow.updateReviewDraft({ custom_fields })
						}
						expanded={showCustomFields}
						onToggle={toggleCustomFields}
						idPrefix="review"
					/>
				{/if}

				<details class="text-caption text-neutral-400">
					<summary class="min-h-touch cursor-pointer py-3">{t('About changing photos')}</summary>
					<p class="text-caption text-neutral-400">
						{t(
							'Photo changes here update attachments only and keep your manual fields; they do not rerun AI. To analyze new views, use Back to Capture, then Change photos or analysis options and explicitly Reanalyze with AI.'
						)}
					</p>
				</details>
				<!-- Images panel -->
				<ImagesPanel
					bind:images={() => allImages, setReviewImages}
					customThumbnail={editedItem.customThumbnail}
					onCustomThumbnailClear={() => {
						if (editedItem) {
							workflow.updateReviewDraft({ customThumbnail: undefined });
						}
					}}
					expanded={showImagesPanel}
					onToggle={toggleImagesPanel}
					{maxFileSizeMb}
					{maxImages}
				/>

				{#if !editedItem.entity_type_id && !editedItem.template_id}
					{#key editedItem.reviewId}
						<AiCorrectionPanel
							expanded={showAiCorrection}
							loading={isProcessing}
							onToggle={toggleAiCorrection}
							onCorrect={handleAiCorrection}
						/>
					{/key}
				{/if}
			</div>
		</div>
	{:else}
		<div class="py-12 text-center text-neutral-500">
			<p>{t('No items to review')}</p>
		</div>
	{/if}

	{#if showThumbnailEditor && editedItem && allImages.length > 0}
		<ThumbnailEditor
			images={availableImages}
			itemName={editedItem.name}
			initialTransform={editedItem.thumbnailTransform}
			onSave={handleThumbnailSave}
			onClose={() => (showThumbnailEditor = false)}
		/>
	{/if}
</div>

<!-- Sticky action footer -->
{#if editedItem}
	<div
		class="bottom-nav-offset fixed z-40 border-t border-neutral-700 bg-neutral-900/95 backdrop-blur-lg inset-x-0"
	>
		<AppContainer>
			<div
				class="flex items-center {canGoBack || researchAction?.count
					? 'justify-between gap-2 px-4'
					: 'justify-center py-3 md:hidden'}"
			>
				{#if researchAction?.count}
					<button
						type="button"
						class="min-h-touch text-left text-body-sm font-medium text-neutral-300 hover:underline"
						disabled={researchAction.busy || isProcessing}
						onclick={() => research?.discardSuggestions()}>{t('Discard suggestions')}</button
					>
				{:else if canGoBack}
					<button
						type="button"
						class="flex min-h-touch items-center gap-1 text-body-sm font-medium text-primary-300"
						onclick={() => moveReview('previous')}
						disabled={isProcessing}
					>
						<ChevronLeft size={18} />{t('Previous item')}
					</button>
				{/if}
				<span role="status" aria-atomic="true" class="text-body-sm font-medium text-neutral-300">
					{t('Item')}
					{currentIndex + 1}
					{t('of')}
					{detectedItems.length}
				</span>
			</div>
			<!-- Action buttons -->
			<div class="flex gap-3 px-4 pb-4">
				{#if researchAction?.busy}
					<Button full disabled variant="secondary">{t('Processing...')}</Button>
				{:else if researchAction?.count}
					{#if researchAction.selected}
						<Button variant="secondary" onclick={() => research?.showResult()}
							><ArrowUp size={16} aria-hidden="true" class="hidden shrink-0 min-[25rem]:block" />{t(
								'Suggestions'
							)}</Button
						>
						<Button variant="primary" full disabled={isProcessing} onclick={() => research?.adopt()}
							>{t(researchAction.selected === 1 ? 'Adopt {count} field' : 'Adopt {count} fields', {
								count: researchAction.selected,
							})}</Button
						>
					{:else}
						<Button variant="primary" full onclick={() => research?.showResult()}
							>{t(
								researchAction.count === 1 ? 'View {count} suggestion' : 'View {count} suggestions',
								{ count: researchAction.count }
							)}</Button
						>
					{/if}
				{:else}
					{#if !workflow.isEditingFailedItem}
						<div class="flex-1">
							<Button
								variant="secondary"
								full
								onclick={() => moveReview('skip')}
								disabled={isProcessing}
							>
								<ChevronsRight size={20} strokeWidth={1.5} class="hidden min-[24rem]:block" />
								<span>{t('Skip')}</span>
							</Button>
						</div>
					{/if}
					<div
						class="flex flex-1 items-center gap-1"
						use:longpress={{
							onLongPress: handleLongPressConfirm,
							disabled: isProcessing || workflow.isEditingFailedItem,
						}}
					>
						<Button
							variant="primary"
							full
							onclick={() => moveReview('confirm')}
							disabled={isProcessing}
						>
							<Check size={20} strokeWidth={2} class="hidden min-[24rem]:block" />
							<span>{workflow.isEditingFailedItem ? t('Save Changes') : t('Confirm')}</span>
						</Button>
						{#if !workflow.isEditingFailedItem}
							<InfoTooltip text={t('Long-press to confirm all remaining items at once.')} />
						{/if}
					</div>
				{/if}
			</div>
		</AppContainer>
	</div>
{/if}

<!-- Confirm All Dialog -->
<ConfirmDialog
	open={showConfirmAllDialog}
	title={t('Confirm All Remaining Items')}
	message={t(
		remainingCount === 1
			? 'Confirm all {count} remaining item and proceed to review & submit?'
			: 'Confirm all {count} remaining items and proceed to review & submit?',
		{ count: remainingCount }
	)}
	confirmLabel={t('Confirm All')}
	cancelLabel={t('Cancel')}
	onConfirm={handleConfirmAll}
	onCancel={() => (showConfirmAllDialog = false)}
/>
