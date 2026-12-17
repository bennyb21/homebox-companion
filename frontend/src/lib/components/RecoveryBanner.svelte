<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	/**
	 * RecoveryBanner - Prompts user to recover a crashed session
	 *
	 * Shown when a recoverable session is detected (e.g., after page reload mid-workflow).
	 * Provides options to resume the session or start fresh.
	 */
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import ImageIcon from '@lucide/svelte/icons/image';
	import CheckSquare from '@lucide/svelte/icons/check-square';
	import Play from '@lucide/svelte/icons/play';
	import type { SessionSummary } from '$lib/services/sessionPersistence';
	import Button from './Button.svelte';

	interface Props {
		/** Summary of the recoverable session */
		summary: SessionSummary;
		/** Callback when user chooses to resume the session */
		onResume: () => void;
		/** Callback when user chooses to dismiss and start fresh */
		onDismiss: () => void;
		/** Whether a recovery operation is in progress */
		loading?: boolean;
	}

	let { summary, onResume, onDismiss, loading = false }: Props = $props();

	// Human-readable status
	function getStatusText(status: string): string {
		switch (status) {
			case 'location':
				return t('selecting a location');
			case 'capturing':
				return t('capturing photos');
			case 'analyzing':
				return t('analyzing photos');
			case 'partial_analysis':
				return t('analyzing photos');
			case 'reviewing':
				return t('reviewing items');
			case 'confirming':
				return t('confirming items');
			case 'submitting':
				return t('submitting items');
			default:
				return t('in progress');
		}
	}
</script>

<div
	class="mb-4 overflow-hidden rounded-xl border border-primary-500/30 bg-primary-500/10 shadow-lg"
	role="alert"
	aria-live="polite"
>
	<div class="p-4">
		<!-- Header -->
		<div class="mb-3 flex items-start gap-3">
			<!-- Recovery icon -->
			<div class="flex shrink-0 items-center justify-center rounded-full bg-primary-500/20 size-10">
				<RefreshCw class="text-primary-400" size={20} strokeWidth={1.5} />
			</div>

			<div class="min-w-0 flex-1 wrap-break-word">
				<h3 class="text-body font-semibold text-primary-100">
					{summary.locationName || t('Local draft')}
				</h3>
				<p class="mt-1 text-body-sm text-primary-200/80">
					{t('Last step:')}
					{getStatusText(summary.status)} · {summary.ageText}
				</p>
			</div>
		</div>

		<!-- Session details -->
		<div class="mb-4 flex flex-wrap gap-x-4 gap-y-2 text-caption text-primary-200/70">
			{#if summary.itemCount > 0 && !summary.confirmedCount}
				<span
					>{t(summary.itemCount === 1 ? '{count} item' : '{count} items', {
						count: summary.itemCount,
					})}</span
				>
			{/if}
			{#if summary.imageCount > 0}
				<div class="flex items-center gap-1.5">
					<ImageIcon size={14} strokeWidth={1.5} />
					<span
						>{t(summary.imageCount === 1 ? '{count} photo' : '{count} photos', {
							count: summary.imageCount,
						})}</span
					>
				</div>
			{/if}
			{#if summary.confirmedCount > 0}
				<div class="flex items-center gap-1.5">
					<CheckSquare size={14} strokeWidth={1.5} />
					<span
						>{t(summary.confirmedCount === 1 ? '{count} item' : '{count} items', {
							count: summary.confirmedCount,
						})}
						{t('confirmed')}</span
					>
				</div>
			{/if}
		</div>

		<div class="flex flex-col gap-2 sm:flex-row">
			<Button variant="primary" onclick={onResume} disabled={loading}>
				{#if loading}
					<div
						class="animate-spin rounded-full border-2 border-current border-t-transparent size-4"
					></div>
					<span>{t('Recovering...')}</span>
				{:else}
					<Play size={16} strokeWidth={1.5} />
					<span>{t('Resume Session')}</span>
				{/if}
			</Button>
			<Button variant="ghost" onclick={onDismiss} disabled={loading}>
				<span>{t('Discard draft')}</span>
			</Button>
		</div>
	</div>
</div>
