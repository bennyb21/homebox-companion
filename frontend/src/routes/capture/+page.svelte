<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { slide } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { showToast } from '$lib/stores/ui.svelte';
	import { markSessionExpired } from '$lib/stores/auth.svelte';
	import { scanWorkflow } from '$lib/workflows/scan.svelte';
	import { hasToken } from '$lib/utils/token';
	import { routeGuards } from '$lib/utils/routeGuard';
	import { getInitPromise } from '$lib/services/bootstrap';
	import { createLogger } from '$lib/utils/logger';
	import { getConfig } from '$lib/api/settings';
	import { validateCaptureImage } from '$lib/utils/validateCaptureImage';
	import { captureSessionScope } from '$lib/services/scanPersistence';
	import CaptureProfileSelector from '$lib/components/CaptureProfileSelector.svelte';
	import Button from '$lib/components/Button.svelte';
	import Switch from '$lib/components/Switch.svelte';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	let showInputChange = $state(false);
	import AppContainer from '$lib/components/AppContainer.svelte';
	import StepIndicator from '$lib/components/StepIndicator.svelte';
	import AnalysisProgressBar from '$lib/components/AnalysisProgressBar.svelte';
	import StatusIcon from '$lib/components/StatusIcon.svelte';
	import { AssetIdInput } from '$lib/components/form';
	import InfoTooltip from '$lib/components/InfoTooltip.svelte';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import X from '@lucide/svelte/icons/x';
	import Camera from '@lucide/svelte/icons/camera';
	import Upload from '@lucide/svelte/icons/upload';
	import Image from '@lucide/svelte/icons/image';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import Lightbulb from '@lucide/svelte/icons/lightbulb';

	const log = createLogger({ prefix: t('Capture') });

	// Capture limits (loaded from config, with safe defaults)
	let maxImages = $state(30);
	let maxFileSizeMb = $state(10);

	let fileInput = $state<HTMLInputElement>();
	let cameraInput = $state<HTMLInputElement>();
	const imageTypes = 'image/jpeg,image/png,image/jpg,image/webp,image/gif,image/heic,image/heif';
	let nextCamera = $state<HTMLInputElement>();
	let nextUpload = $state<HTMLInputElement>();

	// Local UI state (not workflow state)
	let expandedImages = new SvelteSet<number>();
	let additionalImageInputs: { [key: number]: HTMLInputElement } = {};
	let additionalCameraInputs: { [key: number]: HTMLInputElement } = {};
	let analysisAnimationComplete = $state(false);
	let isStartingAnalysis = $state(false);
	let manualRequest = $state<AbortController | null>(null);
	let importing = $state(0);
	let scrollTimeout: number | null = null;
	let disposed = false;

	function clearScrollTimeout(): void {
		if (scrollTimeout !== null) {
			window.clearTimeout(scrollTimeout);
			scrollTimeout = null;
		}
	}

	// Track object URLs for cleanup (prevents memory leaks)
	// Note: We only revoke URLs when images are explicitly removed, NOT on component
	// destroy. This is because the workflow state persists across navigation, and
	// we need the URLs to remain valid if the user navigates back to this page.
	// The browser automatically cleans up Object URLs when the page/tab is closed.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- Internal tracking, not reactive state
	const createdObjectUrls = new Set<string>();

	/** Create an object URL and track it for cleanup */
	function createTrackedObjectUrl(file: File): string {
		const url = URL.createObjectURL(file);
		createdObjectUrls.add(url);
		return url;
	}

	/** Revoke an object URL and remove from tracking */
	function revokeObjectUrl(url: string): void {
		// Only revoke if we created this URL (it's in our tracking set)
		// This handles the case where user navigates back and URLs were
		// created in a previous component instance
		if (createdObjectUrls.has(url)) {
			URL.revokeObjectURL(url);
			createdObjectUrls.delete(url);
			log.debug(`Revoked object URL (${createdObjectUrls.size} remaining)`);
		} else {
			// URL was created by a previous component instance - still try to revoke
			// to free memory, but don't log errors since this is expected behavior
			try {
				URL.revokeObjectURL(url);
			} catch {
				// Ignore - URL may have already been revoked or is invalid
			}
		}
	}

	// Get workflow state for reading
	const workflow = scanWorkflow;
	// A history visit keeps the review checkpoint; restarting capture is an explicit review action.
	let reviewPreview = $state(
		untrack(() => ['reviewing', 'confirming'].includes(workflow.state.status))
	);

	// Derived values from workflow state
	// Using getter pattern to ensure reactivity with class-based $state
	let images = $derived(workflow.state.images);
	let status = $derived(workflow.state.status);
	let isAnalyzing = $derived(status === 'analyzing');
	const inputsLocked = $derived(isAnalyzing || !!manualRequest || status === 'partial_analysis');
	let progress = $derived(workflow.state.analysisProgress);
	let imageStatuses = $derived(workflow.state.imageStatuses);
	let locationPath = $derived(workflow.state.locationPath);
	let parentItemName = $derived(workflow.state.parentItemName);

	// Analysis status counts (computed once for efficiency)
	let failedImageCount = $derived(
		Object.values(imageStatuses).filter((s) => s === 'failed').length
	);
	let succeededImageCount = $derived(
		Object.values(imageStatuses).filter((s) => s === 'success').length
	);
	let detectedItemCount = $derived(workflow.state.detectedItems.length);

	// Total image count including additional images (for limit enforcement)
	let totalImageCount = $derived(
		images.reduce((count, img) => count + 1 + (img.additionalFiles?.length || 0), 0)
	);

	// True while analyzing OR while the completion animation is playing
	// This prevents UI elements from appearing/disappearing during animation
	let showAnalyzingUI = $derived(
		!reviewPreview && (isAnalyzing || (status === 'reviewing' && !analysisAnimationComplete))
	);

	// Cleanup orphaned Object URLs when workflow is reset (images array becomes empty)
	// This handles cases like workflow.startNew() or workflow.reset()
	let previousImageCount = 0;
	$effect(() => {
		const currentCount = images.length;
		// If images were cleared (went to 0 from non-zero), revoke all tracked URLs
		if (previousImageCount > 0 && currentCount === 0) {
			log.debug(`Workflow reset detected, revoking ${createdObjectUrls.size} orphaned URLs`);
			for (const url of createdObjectUrls) {
				URL.revokeObjectURL(url);
			}
			createdObjectUrls.clear();
		}
		previousImageCount = currentCount;
	});

	// Apply route guard; an existing review is shown as a read-only source-photo preview.
	onMount(async () => {
		// Wait for auth initialization to complete to avoid race conditions
		// where we check isAuthenticated before initializeAuth clears expired tokens
		await getInitPromise();

		if (disposed || !routeGuards.capture()) return;
		reviewPreview = ['reviewing', 'confirming'].includes(workflow.state.status);

		// Load capture limits from config
		try {
			const config = await getConfig();
			if (disposed) return;
			maxImages = config.capture_max_images;
			maxFileSizeMb = config.capture_max_file_size_mb;
		} catch (error) {
			log.warn('Failed to load capture config, using defaults', error);
		}

		if (disposed) return;

		// If workflow is complete (just finished submission), reset for a new scan session
		if (workflow.state.status === 'complete') {
			log.info('Workflow complete, resetting for new scan session');
			workflow.startNew();
		}
	});

	// Watch for workflow errors
	$effect(() => {
		if (workflow.state.error) {
			showToast(workflow.state.error, 'error');
			workflow.clearError();
		}
	});

	onDestroy(() => {
		disposed = true;
		manualRequest?.abort();
		clearScrollTimeout();
	});

	// Handle analysis animation completion - navigate directly to avoid CaptureButtons appearing
	function handleAnalysisComplete(attemptId: number) {
		if (reviewPreview) return;
		if (workflow.analysisAttemptId !== attemptId || workflow.state.status !== 'reviewing') return;

		analysisAnimationComplete = true;
		// Clear progress after animation finishes
		workflow.clearAnalysisProgress(attemptId);

		// Navigate immediately to prevent UI shift from buttons reappearing
		if (workflow.analysisAttemptId === attemptId && workflow.state.status === 'reviewing') {
			goto(resolve('/review'));
		}
	}

	// ==========================================================================
	// FILE HANDLING
	// ==========================================================================

	/** Validate before mutating workflow state; recheck scope, identity and limits after every await. */
	async function acceptFiles(files: File[], imageIndex?: number | 'next') {
		if (inputsLocked || !files.length) return;
		importing++;
		try {
			await importFiles(files, imageIndex);
		} finally {
			importing--;
		}
	}
	async function importFiles(files: File[], imageIndex?: number | 'next') {
		const scope = JSON.stringify(captureSessionScope());
		const locationId = workflow.state.locationId;
		const attemptId = workflow.analysisAttemptId;
		const startGroup = imageIndex === 'next';
		let targetFile =
			typeof imageIndex === 'number' ? workflow.state.images[imageIndex]?.file : undefined;
		if (typeof imageIndex === 'number' && !targetFile) return;
		const isCurrent = () =>
			!disposed &&
			scope !== 'null' &&
			JSON.stringify(captureSessionScope()) === scope &&
			workflow.state.locationId === locationId &&
			workflow.analysisAttemptId === attemptId &&
			['idle', 'capturing'].includes(workflow.state.status) &&
			(targetFile ? workflow.state.images.some((image) => image.file === targetFile) : true);
		for (const file of files) {
			let validated: File;
			try {
				validated = await validateCaptureImage(file, maxFileSizeMb);
			} catch (error) {
				if (isCurrent())
					showToast(
						error instanceof Error ? error.message : t('Unable to read this image.'),
						'warning'
					);
				continue;
			}
			if (!isCurrent()) return;
			const current = workflow.state.images;
			const count = current.reduce(
				(total, image) => total + 1 + (image.additionalFiles?.length ?? 0),
				0
			);
			if (count >= maxImages) {
				showToast(t('Maximum {p0} images allowed', { p0: maxImages }), 'warning');
				return;
			}
			const previewUrl = createTrackedObjectUrl(validated);
			if (targetFile) {
				const currentIndex = current.findIndex((image) => image.file === targetFile);
				workflow.addAdditionalImages(currentIndex, [validated], [previewUrl]);
			} else {
				workflow.addImage(
					{
						file: validated,
						dataUrl: previewUrl,
						separateItems: false,
						entity_type_id: '__auto__',
						extraInstructions: '',
					},
					startGroup
				);
				// Pin the rest of this selection to the group opened by the first valid file.
				if (!workflow.oneItemPerPhoto) targetFile = validated;
				expandedImages.clear();
			}
		}
	}

	function handleFileSelect(e: Event, next = false) {
		const input = e.target as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		const currentGroup = !workflow.oneItemPerPhoto && images.length ? images.length - 1 : undefined;
		void acceptFiles(files, next ? 'next' : currentGroup);
	}

	function handleAdditionalImageSelect(imageIndex: number, e: Event) {
		const input = e.target as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		void acceptFiles(files, imageIndex);
	}

	/** Keep ordinary text paste intact; validate clipboard photos through the same path. */
	function handlePaste(imageIndex: number, e: ClipboardEvent) {
		const files = Array.from(e.clipboardData?.items ?? [])
			.filter((item) => item.type.startsWith('image/'))
			.map((item) => item.getAsFile())
			.filter((file): file is File => file !== null);
		if (!files.length) return;
		e.preventDefault();
		void acceptFiles(files, imageIndex);
	}

	// ==========================================================================
	// IMAGE ACTIONS
	// ==========================================================================

	function toggleImageExpanded(index: number) {
		if (expandedImages.has(index)) {
			// Collapse if already expanded
			expandedImages.clear();
		} else {
			// Expand this one and collapse all others
			expandedImages.clear();
			expandedImages.add(index);
		}
	}

	function removeImage(index: number) {
		// Revoke object URLs before removing to free memory
		const imageToRemove = images[index];
		if (imageToRemove) {
			revokeObjectUrl(imageToRemove.dataUrl);
			// Also revoke any additional image URLs
			if (imageToRemove.additionalDataUrls) {
				for (const url of imageToRemove.additionalDataUrls) {
					revokeObjectUrl(url);
				}
			}
		}

		workflow.removeImage(index);
		// Update expanded indices: remove this index and shift higher indices down
		const updated = [...expandedImages]
			.filter((i) => i !== index)
			.map((i) => (i > index ? i - 1 : i));
		expandedImages.clear();
		updated.forEach((i) => expandedImages.add(i));
	}

	function updateImageOption(
		index: number,
		field: 'separateItems' | 'extraInstructions' | 'assetId',
		value: boolean | string | null
	) {
		workflow.updateImageOptions(index, { [field]: value });
	}

	function removeAdditionalImage(imageIndex: number, additionalIndex: number) {
		// Revoke object URL before removing to free memory
		const image = images[imageIndex];
		if (image?.additionalDataUrls?.[additionalIndex]) {
			revokeObjectUrl(image.additionalDataUrls[additionalIndex]);
		}

		workflow.removeAdditionalImage(imageIndex, additionalIndex);
	}

	// ==========================================================================
	// HELPERS
	// ==========================================================================

	function formatFileSize(bytes: number): string {
		if (bytes < 1024) return bytes + ' B';
		if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
		return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
	}

	async function goBack() {
		if (await workflow.visitStep(1)) await goto(resolve('/location'));
	}

	// ==========================================================================
	// ANALYSIS - delegate to workflow
	// ==========================================================================

	async function startManualReview() {
		if (manualRequest || importing || isStartingAnalysis || isAnalyzing) return;
		if (!hasToken()) {
			markSessionExpired();
			return;
		}
		const controller = new AbortController();
		manualRequest = controller;
		try {
			analysisAnimationComplete = true;
			if (await workflow.startManualReview(controller.signal)) await goto(resolve('/review'));
		} finally {
			manualRequest = null;
		}
	}

	async function startAnalysis() {
		if (manualRequest || importing) return;
		// Entry logging
		log.info('Analyze button clicked');

		// Prevent double-clicks
		if (isStartingAnalysis || isAnalyzing) {
			log.debug('Analysis already starting or in progress, ignoring click');
			return;
		}

		isStartingAnalysis = true;
		log.debug('Starting analysis flow...');
		let startingAttemptId = workflow.analysisAttemptId;

		try {
			// Check token validity before starting analysis
			log.debug('Checking authentication...');
			if (!hasToken()) {
				// Token missing - trigger re-auth modal
				log.warn('Auth check failed, marking session expired');
				markSessionExpired();
				return;
			}
			log.debug('Auth check passed');

			// Before workflow call
			log.info(`Starting workflow analysis for ${workflow.state.images.length} image(s)`);
			analysisAnimationComplete = false;
			// Collapse all expanded cards when analysis starts
			expandedImages.clear();
			// Scroll to top of app after analysis starts
			clearScrollTimeout();
			scrollTimeout = window.setTimeout(() => {
				scrollTimeout = null;
				window.scrollTo({ top: 0, behavior: 'smooth' });
			}, 100);
			const analysisPromise = workflow.startAnalysis();
			startingAttemptId = workflow.analysisAttemptId;
			await analysisPromise;
			log.debug('Workflow.startAnalysis() completed');
		} catch (error) {
			// Error logging
			log.error('Analysis failed with exception', error);
			throw error;
		} finally {
			if (workflow.analysisAttemptId === startingAttemptId) {
				isStartingAnalysis = false;
			}
		}
	}

	function cancelAnalysis() {
		clearScrollTimeout();
		workflow.cancelAnalysis();
		// Reset the starting flag in case cancel happened during startup
		isStartingAnalysis = false;
	}
</script>

<ConfirmDialog
	open={showInputChange}
	title={t('Discard analysis results and manual edits?')}
	message={t(
		'Changing photos, grouping or analysis options discards all current results, manual edits and removed-draft undo history. Source and added review photos, location and capture options are kept. Reanalysis only runs when you explicitly request it.'
	)}
	confirmLabel={t('Discard results and edit inputs')}
	onCancel={() => {
		showInputChange = false;
	}}
	onConfirm={async () => {
		if (await workflow.discardAnalysisForInputChange()) reviewPreview = false;
		showInputChange = false;
	}}
/>

<svelte:head>
	<title>{t('Capture Items - Homebox Companion')}</title>
</svelte:head>

<div class="animate-in pb-28">
	<StepIndicator currentStep={2} compact />

	<h2 class="mb-1 text-h2 text-neutral-100">{t('Capture Items')}</h2>
	{#if reviewPreview}
		<p class="mb-6 text-body-sm text-neutral-400">
			{t('These are your original photos. Return to your draft to keep editing.')}
		</p>
		{#if locationPath}
			<p class="mb-4 text-body-sm text-neutral-300">{t('Location:')} {locationPath}</p>
		{/if}
		<Button
			variant="secondary"
			onclick={() => {
				showInputChange = true;
			}}
			disabled={workflow.captureLocked}>{t('Change photos or analysis options')}</Button
		>
		<div class="space-y-4">
			{#each images as image, index (image.dataUrl)}
				<div class="card space-y-3">
					<h3 class="text-body-sm font-semibold text-neutral-200">{t('Item photo')} {index + 1}</h3>
					<img
						src={image.dataUrl}
						alt={t('Captured {count}', { count: index + 1 })}
						class="max-h-64 w-full rounded-lg object-contain"
					/>
					{#if image.additionalDataUrls?.length}
						<div class="flex flex-wrap gap-3">
							{#each image.additionalDataUrls as additionalUrl, additionalIndex (additionalUrl)}
								<img
									src={additionalUrl}
									alt={t('Item {item}, additional photo {photo}', {
										item: index + 1,
										photo: additionalIndex + 1,
									})}
									class="rounded-lg object-contain size-20"
								/>
							{/each}
						</div>
					{/if}
				</div>
			{/each}
		</div>
	{:else}
		<Switch
			label={t('One item per photo')}
			checked={workflow.oneItemPerPhoto}
			disabled={inputsLocked || !!importing}
			onchange={(checked) => workflow.setOneItemPerPhoto(checked)}
		/>
		{#if !images.length}
			<p class="mt-2 text-body-sm font-medium text-neutral-100">
				{workflow.oneItemPerPhoto ? t('One item per photo') : t('Multiple photos of one item')}
			</p>
			<p class="mb-3 text-caption text-neutral-400">
				{workflow.oneItemPerPhoto
					? t('Each photo creates one item, not multiple objects within a photo.')
					: t('All photos show one item and are analyzed together.')}
			</p>
		{:else if images.length > 1 && !workflow.oneItemPerPhoto && totalImageCount > images.length}
			<p class="mb-2 text-caption text-neutral-400">
				{t('Turning this on splits all groups into individual photos.')}
			</p>
		{:else if images.length > 1 && workflow.oneItemPerPhoto}
			<p class="mb-2 text-caption text-neutral-400">
				{t('Turning this off groups all photos into one item.')}
			</p>
		{/if}
		{#if workflow.legacyGrouping}
			<p class="mb-3 text-caption text-warning-300">
				{t(
					'Legacy draft: existing photo groups and results are preserved. Choose a grouping mode explicitly to adopt the new behavior.'
				)}
			</p>
		{/if}
		{#if workflow.analysisStale}
			<p class="mb-3 text-body-sm text-warning-300">
				{t(
					'Analysis is stale. Review the inputs, then explicitly Reanalyze with AI. No analysis has been started.'
				)}
			</p>
		{/if}

		<div class="mb-3 flex flex-wrap items-center justify-between gap-2 text-body-sm">
			{#if locationPath}
				<div class="flex min-w-0 items-center gap-2 text-neutral-400">
					<button
						type="button"
						class="flex shrink-0 items-center justify-center rounded-lg bg-primary-500/10 text-neutral-400 transition-colors hover:bg-primary-500/20 hover:text-neutral-200 size-10"
						aria-label={t('Change location')}
						onclick={goBack}
						disabled={inputsLocked || !!importing}
					>
						<ChevronLeft size={24} strokeWidth={2} />
					</button>
					<div class="min-w-0 wrap-anywhere">
						<div class="flex items-center gap-1">
							<MapPin class="shrink-0" size={16} /><span class="sr-only"
								>{t('Items will be added to:')}</span
							><span class="font-semibold text-neutral-200">{locationPath}</span>
						</div>
						{#if parentItemName}<span
								>{t('Inside:')} <span class="text-primary-400">{parentItemName}</span></span
							>{/if}
					</div>
				</div>
			{/if}
			<p class="text-body-sm text-neutral-200">
				{t(images.length === 1 ? '{count} item' : '{count} items', { count: images.length })} · {t(
					totalImageCount === 1 ? '{count} photo' : '{count} photos',
					{ count: totalImageCount }
				)}
			</p>
		</div>

		<!-- Analysis progress bar (above images for context) -->
		{#if progress && showAnalyzingUI}
			<div class="mb-4">
				{#key workflow.analysisAttemptId}
					{@const analysisAttemptId = workflow.analysisAttemptId}
					<AnalysisProgressBar
						current={progress.current}
						total={progress.total}
						runId={analysisAttemptId}
						ready={status === 'reviewing'}
						message={status === 'reviewing'
							? t('Analysis complete!')
							: progress.message || t('Analyzing...')}
						onComplete={() => handleAnalysisComplete(analysisAttemptId)}
					/>
				{/key}
			</div>
		{/if}

		<!-- Partial failure panel (when some images failed analysis) -->
		{#if status === 'partial_analysis'}
			<div
				class="mb-4 rounded-xl border border-warning-500/30 bg-warning-500/10 p-4"
				transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}
			>
				<div class="mb-4 flex items-start gap-3">
					<!-- Warning icon -->
					<TriangleAlert class="mt-0.5 shrink-0 text-warning-400" size={24} strokeWidth={1.5} />

					<div class="flex-1">
						<h3 class="mb-1 text-body font-semibold text-warning-100">
							{t('Some Images Failed to Analyze')}
						</h3>
						<p class="mb-3 text-body-sm text-warning-200/80">
							{failedImageCount}
							{t('of')}
							{images.length}
							{t(
								'photo groups need review. Fill in the missing items manually or retry their analysis.'
							)}
						</p>

						<!-- Stats -->
						<div class="mb-4 flex flex-wrap gap-3 text-caption">
							<div class="flex items-center gap-1.5">
								<div class="bg-success-400 rounded-full size-2"></div>
								<span class="text-neutral-300">{succeededImageCount} {t('succeeded')}</span>
							</div>
							<div class="flex items-center gap-1.5">
								<div class="bg-error-400 rounded-full size-2"></div>
								<span class="text-neutral-300">{failedImageCount} {t('failed')}</span>
							</div>
							<div class="flex items-center gap-1.5">
								<div class="rounded-full bg-primary-400 size-2"></div>
								<span class="text-neutral-300">{detectedItemCount} {t('items detected')}</span>
							</div>
						</div>

						<!-- Action buttons -->
						<div class="grid gap-2 lg:grid-cols-3">
							<Button
								variant="warning"
								onclick={async () => {
									// Reset animation flag so progress bar works correctly
									analysisAnimationComplete = false;
									await workflow.retryFailedAnalysis();
								}}
								disabled={isStartingAnalysis || !!manualRequest}
							>
								<RefreshCw size={16} strokeWidth={1.5} />
								<span>{t('Retry Failed Images')}</span>
							</Button>
							<Button
								variant="primary"
								onclick={() => {
									workflow.continueWithSuccessful();
									goto(resolve('/review'));
								}}
								disabled={isStartingAnalysis || !!manualRequest}
							>
								<span>{t('Continue with Successful')}</span>
								<ChevronRight size={16} strokeWidth={1.5} />
							</Button>
							<Button
								variant="secondary"
								onclick={() => {
									workflow.removeFailedImages();
									goto(resolve('/review'));
								}}
								disabled={isStartingAnalysis || !!manualRequest}
							>
								<Trash2 size={16} strokeWidth={1.5} />
								<span>{t('Remove Failed')}</span>
							</Button>
						</div>
					</div>
				</div>
			</div>
		{/if}

		<!-- Image list with collapsible cards -->
		{#if images.length > 0}
			<div class="mb-4 space-y-3">
				{#if totalImageCount < maxImages && !showAnalyzingUI && status !== 'partial_analysis'}
					<div class="grid grid-cols-2 gap-2">
						<button
							type="button"
							class="flex min-h-touch items-center justify-center gap-2 rounded-xl bg-primary-500/10 px-2 py-3 text-body-sm font-medium text-primary-300 hover:bg-primary-500/20"
							disabled={inputsLocked || !!importing}
							onclick={() => cameraInput?.click()}
						>
							<Camera class="shrink-0" size={20} />
							{workflow.oneItemPerPhoto
								? t('Camera')
								: t('Photo for item {item}', { item: images.length })}
						</button>
						{#if !workflow.oneItemPerPhoto}
							<button
								type="button"
								class="flex min-h-touch items-center justify-center gap-2 rounded-xl bg-primary-600 px-2 py-3 text-body-sm font-semibold text-neutral-100 hover:bg-primary-500"
								disabled={inputsLocked || !!importing}
								onclick={() => nextCamera?.click()}
							>
								<Camera class="shrink-0" size={20} />{t('Next item')}
							</button>
						{/if}
						<button
							type="button"
							class="flex min-h-touch items-center justify-center gap-2 rounded-xl border border-neutral-700 px-2 text-caption font-medium text-neutral-200 hover:bg-neutral-800"
							disabled={inputsLocked || !!importing}
							onclick={() => fileInput?.click()}
						>
							<Upload class="shrink-0" size={16} />{workflow.oneItemPerPhoto
								? t('Upload')
								: t('Upload to item {item}', { item: images.length })}
						</button>
						{#if !workflow.oneItemPerPhoto}
							<button
								type="button"
								class="flex min-h-touch items-center justify-center gap-2 rounded-xl border border-neutral-700 px-2 text-caption font-medium text-neutral-200 hover:bg-neutral-800"
								disabled={inputsLocked || !!importing}
								onclick={() => nextUpload?.click()}
							>
								<Upload class="shrink-0" size={16} />{t('Upload as new item')}
							</button>
						{/if}
					</div>
				{/if}

				{#each images as image, index (image.dataUrl)}
					{@const missing = status === 'partial_analysis' && imageStatuses[index] === 'failed'}
					{@const optionsLocked = inputsLocked && (!missing || !!manualRequest)}
					<div
						class="overflow-hidden rounded-xl border border-neutral-700 bg-neutral-900 shadow-sm transition-all hover:border-neutral-600"
					>
						<!-- Header (always visible) -->
						<div class="flex items-center gap-3 p-3">
							<!-- Thumbnail -->
							<div class="relative shrink-0 overflow-hidden rounded-lg bg-neutral-800 size-16">
								<img
									src={image.dataUrl}
									alt={t('Captured {count}', { count: index + 1 })}
									class="object-cover size-full"
								/>
								<div
									class="absolute bottom-0.5 right-0.5 rounded bg-neutral-950/70 px-1.5 py-0.5 text-caption font-medium text-neutral-100"
								>
									{index + 1}
								</div>
							</div>

							<!-- Title, Image count and total size -->
							<div class="min-w-0 flex-1">
								<p class="text-body-sm font-semibold text-neutral-100">
									{t('Item #')}
									{String(index + 1).padStart(3, '0')}
									{#if missing}<span class="text-warning-300"> · {t('failed')}</span>{/if}
								</p>
								<p class="text-caption text-neutral-400">
									{t('Image Count:')}
									{1 + (image.additionalFiles?.length || 0)}
								</p>
								<p class="text-caption text-neutral-400">
									{t('Total Size:')}
									{formatFileSize(
										image.file.size +
											(image.additionalFiles?.reduce((sum, f) => sum + f.size, 0) || 0)
									)}
								</p>
							</div>

							<!-- Action buttons / status -->
							<div class="flex items-center gap-1">
								{#if showAnalyzingUI && imageStatuses[index]}
									<!-- Show status icon during analysis -->
									<StatusIcon status={imageStatuses[index]} size="sm" />
								{:else}
									<button
										type="button"
										class="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-200"
										aria-label={expandedImages.has(index)
											? t('Collapse options')
											: t('Expand options')}
										onclick={() => toggleImageExpanded(index)}
										disabled={optionsLocked}
									>
										<ChevronDown
											class="transition-transform duration-200 {expandedImages.has(index)
												? 'rotate-180'
												: ''}"
											size={20}
											strokeWidth={1.5}
										/>
									</button>
									<button
										type="button"
										class="hover:text-error-400 rounded-lg p-2 text-neutral-400 transition-colors hover:bg-error-500/10"
										aria-label={t('Remove image')}
										onclick={() => removeImage(index)}
										disabled={inputsLocked}
									>
										<X size={20} strokeWidth={1.5} />
									</button>
								{/if}
							</div>
						</div>

						<!-- Expandable options -->
						{#if expandedImages.has(index)}
							<div
								class="mt-0 space-y-3 border-t border-neutral-800 px-3 pb-3 pt-0"
								transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}
							>
								<CaptureProfileSelector
									value={image.entity_type_id}
									disabled={optionsLocked}
									onChange={(entity_type_id, template_id) =>
										workflow.updateImageOptions(index, { entity_type_id, template_id })}
								/>
								<!-- Asset ID section -->
								{#if !image.separateItems}
									<div>
										<div class="mb-2 flex items-center gap-0.5">
											<span class="text-body-sm font-medium text-neutral-200">{t('Asset ID')}</span>
											<InfoTooltip
												text={t(
													'Enter an asset ID manually or scan a pre-printed QR code. Leave blank for auto-assignment.'
												)}
											/>
										</div>
										<AssetIdInput
											identity={image.dataUrl}
											value={image.assetId ?? null}
											disabled={optionsLocked}
											onChange={(value) => updateImageOption(index, 'assetId', value)}
											showLabel={false}
										/>
									</div>
								{/if}

								<!-- Description section -->
								<div>
									<div class="mb-2 flex items-center gap-0.5">
										<span class="text-body-sm font-medium text-neutral-200">{t('Description')}</span
										>
										<InfoTooltip
											text={t(
												'Describe the item(s) to help with identification. You can also paste images from your clipboard here.'
											)}
										/>
									</div>
									<input
										type="text"
										placeholder={t("Optional: describe what's in this photo...")}
										value={image.extraInstructions}
										oninput={(e) =>
											updateImageOption(
												index,
												'extraInstructions',
												(e.target as HTMLInputElement).value
											)}
										onpaste={(e) => handlePaste(index, e)}
										class="input flex-1 text-body-sm"
										disabled={optionsLocked}
									/>
								</div>

								<!-- Additional images for this item -->
								<input
									type="file"
									accept={imageTypes}
									multiple
									bind:this={additionalImageInputs[index]}
									onchange={(e) => handleAdditionalImageSelect(index, e)}
									class="hidden"
								/>
								<input
									type="file"
									accept={imageTypes}
									capture="environment"
									multiple
									bind:this={additionalCameraInputs[index]}
									onchange={(e) => handleAdditionalImageSelect(index, e)}
									class="hidden"
								/>

								<!-- Additional photos section -->
								<div class="border-t border-neutral-800/50 pt-3">
									<div class="mb-2 flex items-center gap-0.5">
										<span class="text-body-sm font-medium text-neutral-200"
											>{workflow.oneItemPerPhoto
												? t('One item per photo')
												: t('Additional photos')}</span
										>
										<InfoTooltip
											text={t(
												'Add close-ups, labels, serial numbers, different angles, invoices, receipts, etc.'
											)}
										/>
									</div>

									<!-- Buttons first -->
									<div class="mb-3 flex gap-2">
										<button
											type="button"
											class="flex flex-1 items-center justify-center gap-2 rounded-lg border border-dashed border-neutral-600 px-3 py-2.5 transition-all hover:border-primary-500/50 hover:bg-primary-500/5"
											onclick={() => additionalCameraInputs[index]?.click()}
											disabled={inputsLocked || !!importing}
										>
											<Camera class="text-neutral-400" size={16} strokeWidth={1.5} />
											<span class="text-caption font-medium text-neutral-400">{t('Camera')}</span>
										</button>
										<button
											type="button"
											class="flex flex-1 items-center justify-center gap-2 rounded-lg border border-dashed border-neutral-600 px-3 py-2.5 transition-all hover:border-primary-500/50 hover:bg-primary-500/5"
											onclick={() => additionalImageInputs[index]?.click()}
											disabled={inputsLocked || !!importing}
										>
											<Upload class="text-neutral-400" size={16} strokeWidth={1.5} />
											<span class="text-caption font-medium text-neutral-400">{t('Upload')}</span>
										</button>
									</div>

									{#if image.additionalDataUrls && image.additionalDataUrls.length > 0}
										<!-- Gallery below buttons -->
										<div class="mb-2 flex items-center gap-2">
											<Image class="text-primary-400" size={16} strokeWidth={1.5} />
											<span class="text-body-sm font-medium text-neutral-200">
												{t(
													image.additionalDataUrls.length === 1
														? '{count} additional photo'
														: '{count} additional photos',
													{ count: image.additionalDataUrls.length }
												)}
											</span>
										</div>
										<div class="scrollbar-thin -mx-1 flex gap-2 overflow-x-auto px-1 pb-2">
											{#each image.additionalDataUrls as additionalUrl (additionalUrl)}
												{@const additionalIndex = image.additionalDataUrls.indexOf(additionalUrl)}
												<div
													class="group relative shrink-0 overflow-hidden rounded-xl bg-neutral-800 ring-1 ring-neutral-700 size-20"
												>
													<img
														src={additionalUrl}
														alt={t('Additional {count}', { count: additionalIndex + 1 })}
														class="object-cover size-full"
													/>
													<button
														type="button"
														class="absolute right-1 top-1 flex items-center justify-center rounded-full bg-neutral-950/70 [@media(hover:hover)]:opacity-0 focus-visible:opacity-100 transition-all hover:bg-error-600 group-hover:opacity-100 size-6"
														aria-label={t('Remove additional image')}
														onclick={() => removeAdditionalImage(index, additionalIndex)}
														disabled={inputsLocked}
													>
														<X class="text-neutral-100" size={14} strokeWidth={2.5} />
													</button>
													<div
														class="absolute bottom-1 left-1 rounded bg-neutral-950/70 px-1.5 py-0.5 text-xxs font-medium text-neutral-100"
													>
														{additionalIndex + 1}
													</div>
												</div>
											{/each}
										</div>
									{/if}
								</div>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{:else}
			<!-- Enhanced empty state -->
			<div class="mb-6 flex flex-col items-center px-4 py-12">
				<!-- Capture buttons -->
				<div class="mb-6 flex gap-4">
					<button
						type="button"
						class="group flex aspect-square w-28 items-center justify-center rounded-2xl bg-primary-500/10 transition-all hover:bg-primary-500/20"
						onclick={() => cameraInput?.click()}
						disabled={!!importing}
					>
						<div class="flex flex-col items-center gap-2">
							<Camera
								class="text-primary-400 transition-colors group-hover:text-primary-300"
								size={40}
								strokeWidth={1.5}
							/>
							<span
								class="text-caption font-medium text-primary-400 transition-colors group-hover:text-primary-300"
								>{t('Camera')}</span
							>
						</div>
					</button>
					<button
						type="button"
						class="group flex aspect-square w-28 items-center justify-center rounded-2xl bg-primary-500/10 transition-all hover:bg-primary-500/20"
						onclick={() => fileInput?.click()}
						disabled={!!importing}
					>
						<div class="flex flex-col items-center gap-2">
							<Upload
								class="text-primary-400 transition-colors group-hover:text-primary-300"
								size={40}
								strokeWidth={1.5}
							/>
							<span
								class="text-caption font-medium text-primary-400 transition-colors group-hover:text-primary-300"
								>{t('Upload')}</span
							>
						</div>
					</button>
				</div>

				<h3 class="mb-2 text-center text-h3 text-neutral-100">{t('Capture your items')}</h3>
				<p class="mb-4 max-w-xs text-center text-body-sm text-neutral-400">
					{t('Take photos or upload images of items you want to add to your inventory')}
				</p>

				<p class="text-caption text-neutral-500">
					{totalImageCount} / {maxImages}
					{t('images ·')}
					{maxFileSizeMb}{t('MB per file')}
				</p>
			</div>
		{/if}

		<details class="mb-3 text-caption text-neutral-400">
			<summary class="cursor-pointer py-2">{t('Saved photo quality — not AI input')}</summary>
			<p>
				{t(
					'Add a sharp, well-lit close-up of engraved numbers or labels for identification. HBC_IMAGE_QUALITY changes stored Homebox photos; AI images are normally resized to at most 2048 pixels on the longest side and JPEG quality 85.'
				)}
			</p>
		</details>

		<!-- Hidden file inputs -->
		<input
			type="file"
			accept={imageTypes}
			multiple
			bind:this={fileInput}
			onchange={handleFileSelect}
			class="hidden"
		/>
		<input
			type="file"
			accept={imageTypes}
			capture="environment"
			bind:this={cameraInput}
			onchange={handleFileSelect}
			class="hidden"
		/>
		{#if images.length && !workflow.oneItemPerPhoto && totalImageCount < maxImages}
			<input
				type="file"
				accept={imageTypes}
				multiple
				bind:this={nextUpload}
				onchange={(e) => handleFileSelect(e, true)}
				class="hidden"
			/>
			<input
				type="file"
				accept={imageTypes}
				capture="environment"
				bind:this={nextCamera}
				onchange={(e) => handleFileSelect(e, true)}
				class="hidden"
			/>
		{/if}
	{/if}
</div>

<!-- Sticky Analyze button at bottom - above navigation bar -->
<div
	class="bottom-nav-offset fixed z-40 border-t border-neutral-800 bg-neutral-950/95 p-4 backdrop-blur-lg inset-x-0"
>
	<AppContainer>
		{#if reviewPreview}
			<Button
				variant="primary"
				full
				onclick={() =>
					goto(workflow.state.status === 'confirming' ? resolve('/summary') : resolve('/review'))}
			>
				<span
					>{workflow.state.status === 'confirming'
						? t('Return to Summary')
						: t('Return to Review')}</span
				>
				<ChevronRight size={20} strokeWidth={1.5} />
			</Button>
		{:else if showAnalyzingUI && isAnalyzing}
			<Button variant="secondary" full onclick={cancelAnalysis}>
				<X size={20} strokeWidth={1.5} />
				<span>{t('Cancel Analysis')}</span>
			</Button>
		{:else if !showAnalyzingUI}
			<div
				class="grid gap-2 [&>button]:min-h-touch {images.length > 0 && status !== 'partial_analysis'
					? 'grid-cols-2'
					: ''}"
			>
				{#if images.length > 0}
					<Button
						variant="secondary"
						full
						size="sm"
						loading={!!manualRequest}
						disabled={!!importing || isStartingAnalysis}
						onclick={startManualReview}
					>
						{status === 'partial_analysis' ? t('Fill in missing items') : t('Fill in manually')}
					</Button>
				{/if}
				{#if status !== 'partial_analysis'}
					<Button
						variant="primary"
						full
						size={images.length ? 'sm' : 'md'}
						disabled={images.length === 0 || isStartingAnalysis || !!manualRequest || !!importing}
						onclick={startAnalysis}
					>
						{#if isStartingAnalysis}
							<span>{t('Starting...')}</span>
						{:else}
							<span>{workflow.analysisStale ? t('Reanalyze with AI') : t('Analyze with AI')}</span>
						{/if}
						<Lightbulb class="hidden sm:block" size={20} strokeWidth={1.5} />
					</Button>{/if}
			</div>
			{#if images.length === 0}
				<p class="mt-2 text-center text-caption text-neutral-500">{t('Add photos to continue')}</p>
			{/if}
		{/if}
	</AppContainer>
</div>
