<script lang="ts">
	import { t } from '$lib/i18n/index.svelte';

	import { onMount, onDestroy } from 'svelte';
	import type { ItemSummary } from '$lib/types';
	import { request } from '$lib/api/client';
	import Button from '$lib/components/Button.svelte';
	import DiagnosticDetails from '$lib/components/DiagnosticDetails.svelte';
	import ResearchProposals from '$lib/components/ResearchProposals.svelte';
	import ResearchNotice from '$lib/components/ResearchNotice.svelte';
	import { prepareProposals, researchSources, type ResearchProposal } from '$lib/api/research';
	import ResearchProfileSummary from '$lib/components/ResearchProfileSummary.svelte';
	import { researchOutcome, researchJobState, type ResearchResult } from '$lib/api/research';
	import { createUuidV4 } from '$lib/utils/uuid';
	import { getInitPromise } from '$lib/services/bootstrap';
	import AppContainer from '$lib/components/AppContainer.svelte';
	type Proposal = ResearchProposal;
	type Job = {
		id: string;
		item: string;
		state: string;
		result: null | {
			research: ResearchResult;
			proposals: Proposal[];
		};
	};
	let items = $state<ItemSummary[]>([]);
	// Labels are for display only. Selections, job actions and payloads stay keyed by ID.
	const labels = $derived.by(() => {
		const byName = Object.groupBy(items, (item) => item.name.trim().toLowerCase());
		const choices = items.map((item) => {
			const name = item.name.trim().toLowerCase();
			if (byName[name]?.length === 1 && name) return { id: item.id, label: item.name };
			const label = [item.name, item.assetId, item.parentName].filter(Boolean).join(' · ');
			return { id: item.id, label };
		});
		const byLabel = Object.groupBy(choices, (choice) => choice.label.trim().toLowerCase());
		return new Map(
			choices.map(({ id, label }) => {
				const matches = byLabel[label.trim().toLowerCase()];
				if (!label) return [id, id];
				if (!matches || matches.length === 1) return [id, label];
				const suffix = id.slice(-8);
				const key = matches.some((other) => other.id !== id && other.id.endsWith(suffix))
					? id
					: suffix;
				return [id, `${label} · ${key}`];
			})
		);
	});
	// Keep the initial server values separate from the locally editable proposal objects.
	let jobs = $state<(Job & { sourceKey?: string })[]>([]);
	let selected = $state<Record<string, number[]>>({});
	let itemId = $state('');
	const selectedItem = $derived(items.find((item) => item.id === itemId));
	let busy = $state(false);
	let message = $state<import('$lib/i18n/messages').MessageKey | ''>('');
	let idempotency = createUuidV4();
	let lastPayload = '';
	const controller = new AbortController();
	onDestroy(() => controller.abort());
	async function refresh() {
		const received = await request<Job[]>('/research/jobs', { signal: controller.signal });
		const prior = new Map(jobs.map((job) => [job.id, job]));

		const nextSelected: Record<string, number[]> = {};
		jobs = received.map((job) => {
			if (!job.result) return job;
			const sourceKey =
				job.state === 'matched'
					? JSON.stringify([
							job.item,
							job.result.proposals.map((p) => [p.target, p.name, p.current, p.value]),
						])
					: undefined;
			const previous = prior.get(job.id);
			if (sourceKey && previous?.result && previous.sourceKey === sourceKey) {
				nextSelected[job.id] = selected[job.id] ?? [];
				return {
					...job,
					sourceKey,
					result: { ...job.result, proposals: previous.result.proposals },
				};
			}
			return {
				...job,
				sourceKey,
				result: { ...job.result, proposals: prepareProposals(job.result.proposals) },
			};
		});

		selected = nextSelected;
	}
	async function refreshJobs() {
		if (busy) return;
		busy = true;
		try {
			await refresh();
			message = '';
		} catch {
			message = 'Refresh failed';
		} finally {
			busy = false;
		}
	}
	onMount(() => {
		busy = true;
		void (async () => {
			try {
				await getInitPromise();
				items = await request('/items', { signal: controller.signal });
				await refresh();
			} catch {
				message = 'Research jobs unavailable. Capture/save is unaffected.';
			} finally {
				busy = false;
			}
		})();
	});
	async function create() {
		if (busy) return;
		busy = true;
		const payload = {
			item_id: itemId,
		};
		const digest = JSON.stringify(payload);
		if (lastPayload && lastPayload !== digest) idempotency = createUuidV4();
		lastPayload = digest;
		try {
			await request('/research/jobs', {
				method: 'POST',
				signal: controller.signal,
				skipAuthRetry: true,
				body: JSON.stringify({ ...payload, idempotency_key: idempotency }),
			});
			await refresh();
			message = 'Job queued. Refresh to see progress; browser may be closed.';
		} catch {
			message =
				'Request failed or outcome unknown. Refresh before retrying; identical submissions reuse their key.';
		} finally {
			busy = false;
		}
	}
	async function action(job: Job, action: string) {
		if (busy) return;
		busy = true;
		try {
			await request(`/research/jobs/${job.id}/${action}`, {
				method: 'POST',
				signal: controller.signal,
				skipAuthRetry: true,
				...(action === 'apply'
					? {
							body: JSON.stringify({
								selected: selected[job.id] || [],
								edits: Object.fromEntries(
									(selected[job.id] || []).map((i) => [String(i), job.result!.proposals[i].value])
								),
							}),
						}
					: {}),
			});
			await refresh();
		} catch {
			message =
				'Job changed or rights expired. No automatic retry. For an uncertain write, inspect Homebox.';
		} finally {
			busy = false;
		}
	}
	function newDecision() {
		idempotency = createUuidV4();
		message =
			'New paid attempt selected. Review the item and possible additional costs before enqueueing.';
	}
</script>

<AppContainer>
	<div class="space-y-4">
		<h1 class="text-h1 text-neutral-100">{t('Product research jobs')}</h1>
		<ResearchProfileSummary returnTo="research" />
		<ResearchNotice />
		<label
			>{t('Saved item')}<select
				aria-label={t('Saved item')}
				class="input mt-2 w-full min-w-0"
				bind:value={itemId}
				><option value="">{t('Select item')}</option>{#each items as item (item.id)}<option
						value={item.id}>{labels.get(item.id)}</option
					>{/each}</select
			></label
		>
		{#if selectedItem && labels.get(itemId) !== selectedItem.name}
			<p class="text-body-sm text-neutral-300 wrap-anywhere">{labels.get(itemId)}</p>
		{/if}

		<Button variant="secondary" size="sm" type="button" onclick={create} disabled={busy || !itemId}
			>{t('Research this item')}</Button
		>
		<Button variant="secondary" size="sm" type="button" onclick={newDecision} disabled={busy}
			>{t('Start a new paid attempt')}</Button
		>
		<Button variant="secondary" size="sm" type="button" disabled={busy} onclick={refreshJobs}
			>{t('Refresh jobs')}</Button
		>
		<p role="status">{message ? t(message) : ''}</p>
		{#each jobs as job (job.id)}
			<section>
				<h2 class="font-semibold wrap-anywhere">{labels.get(job.item) || job.item}</h2>
				{#if !job.result?.research || job.state !== job.result.research.status}<p>
						{researchJobState(job.state)}
					</p>{/if}
				{#if job.result?.research && !['applied', 'cancelled', 'apply_unknown'].includes(job.state)}<p
					>
						{researchOutcome(job.result.research.status, job.result.research.diagnostic)}
					</p>{/if}
				{#if job.result?.research.diagnostic && job.result.research.status !== 'matched'}<DiagnosticDetails
						diagnostic={job.result.research.diagnostic}
					/>{/if}
				{#if job.state === 'needs_auth'}<Button
						variant="secondary"
						size="sm"
						type="button"
						disabled={busy}
						onclick={() => action(job, 'resume')}>{t('Reauthorize queued job')}</Button
					>{/if}
				{#if ['queued', 'running', 'dispatching', 'needs_auth'].includes(job.state)}<Button
						variant="secondary"
						size="sm"
						type="button"
						disabled={busy}
						onclick={() => action(job, 'cancel')}>{t('Cancel job')}</Button
					>{/if}
				{#if job.state === 'unknown_outcome' || job.state === 'apply_unknown'}<p>
						{t(
							'Outcome unknown. Inspect provider billing or Homebox before explicitly starting another attempt. No automatic retry.'
						)}
					</p>{/if}
				{#if job.result}
					{#if job.result.research.ambiguity}<p>{job.result.research.ambiguity}</p>{/if}
					<p>{t('Sources:')}</p>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- Server-validated external citations -->
					{#each researchSources(job.result.research, job.result.proposals) as source (source.url)}<a
							class="block wrap-break-word underline"
							href={source.url}
							target="_blank"
							rel="noopener noreferrer">{source.title}</a
						>{/each}
					{#if job.state === 'matched'}
						<ResearchProposals
							bind:proposals={job.result.proposals}
							bind:selected={() => selected[job.id] || [], (value) => (selected[job.id] = value)}
							disabled={busy}
						/>
						<Button
							variant="secondary"
							size="sm"
							type="button"
							disabled={busy || !selected[job.id]?.length}
							onclick={() => action(job, 'apply')}>{t('Apply selected to Homebox')}</Button
						>
						<Button
							variant="secondary"
							size="sm"
							type="button"
							disabled={busy}
							onclick={() => action(job, 'cancel')}>{t('Discard suggestions')}</Button
						>
					{/if}
				{/if}
			</section>
		{/each}
	</div>
</AppContainer>
