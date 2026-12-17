<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	import Trash from '@lucide/svelte/icons/trash-2';
	import Check from '@lucide/svelte/icons/check';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import { resetLocationState } from '$lib/stores/locations.svelte';
	let discardOpen = $state(false);
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { scanWorkflow } from '$lib/workflows/scan.svelte';
	const names = $derived([t('Location'), t('Capture'), t('Review'), t('Summary')]);
	async function visit(step: number) {
		if (!(await scanWorkflow.visitStep(step))) return;
		const routes = [
			resolve('/location'),
			resolve('/capture'),
			resolve('/review'),
			resolve('/summary'),
		];
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- All routes resolved above.
		await goto(routes[step - 1]);
	}

	interface Props {
		currentStep: number;
		totalSteps?: number;
		compact?: boolean;
	}

	let { currentStep, totalSteps = 4, compact = false }: Props = $props();

	const steps = $derived(Array.from({ length: totalSteps }, (_, i) => i + 1));
</script>

<div class={compact ? 'mb-3 flex items-center justify-between gap-4' : undefined}>
	<div class="flex items-center justify-center gap-2 {compact ? 'min-w-0 flex-1' : 'mb-6'}">
		{#each steps as step (step)}
			{@const index = step - 1}
			{#if index > 0}
				<!-- Connecting line between steps -->
				<span
					class="h-[3px] max-w-12 flex-1 rounded-full transition-colors duration-300"
					class:bg-success-600={step < currentStep}
					class:bg-primary-600={step === currentStep}
					class:bg-neutral-700={step > currentStep}
				></span>
			{/if}
			<!-- Step circle -->
			<button
				type="button"
				aria-label={t('Step {p0}: {p1}', { p0: step, p1: names[step - 1] })}
				aria-current={step === currentStep ? 'step' : undefined}
				disabled={step === currentStep || !scanWorkflow.canVisitStep(step)}
				onclick={() => visit(step)}
				class="flex items-center justify-center rounded-full text-body-sm font-semibold shadow-sm transition-all duration-300 size-10 {step ===
				currentStep
					? 'bg-primary-600 text-neutral-100 ring-4 ring-primary-500/20'
					: step < currentStep
						? 'bg-success-600 text-neutral-100'
						: 'border border-neutral-700 bg-neutral-800 text-neutral-400'}"
			>
				{#if step < currentStep}
					<Check size={20} strokeWidth={2.5} />
				{:else}
					{step}
				{/if}
			</button>
		{/each}
	</div>
	{#if !scanWorkflow.captureLocked && !scanWorkflow.isAnalyzing && scanWorkflow.state.images.length > 0}
		<button
			type="button"
			class={compact
				? 'flex min-h-touch min-w-touch items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-800 hover:text-error-400'
				: 'mb-4 text-caption text-neutral-400 underline'}
			title={t('Discard entire draft')}
			aria-label={t('Discard entire draft')}
			onclick={() => {
				discardOpen = true;
			}}
			>{#if compact}<Trash size={18} />{:else}{t('Discard entire draft')}{/if}</button
		>
	{/if}
</div>
<ConfirmDialog
	open={discardOpen}
	title={t('Discard entire draft?')}
	message={t(
		'This removes all unsaved photos, results, manual edits and undo history from this capture session. It never deletes items in Homebox.'
	)}
	confirmLabel={t('Discard draft')}
	onCancel={() => {
		discardOpen = false;
	}}
	onConfirm={async () => {
		if (scanWorkflow.captureLocked || scanWorkflow.isAnalyzing) return;
		await scanWorkflow.clearPersistedSession();
		scanWorkflow.reset(false);
		resetLocationState();
		discardOpen = false;
		await goto(resolve('/location'));
	}}
/>
