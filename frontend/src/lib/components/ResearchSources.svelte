<script lang="ts">
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import { t } from '$lib/i18n/index.svelte';
	import type { ResearchResult } from '$lib/api/research';

	let { sources }: { sources: NonNullable<ResearchResult['sources']> } = $props();
	function webAddress(url: string) {
		try {
			const address = new URL(url);
			return ['https:', 'http:'].includes(address.protocol) ? address : null;
		} catch {
			return null;
		}
	}
	const links = $derived(
		sources.flatMap((source) => {
			const address = webAddress(source.url);
			return address ? [{ ...source, host: address.hostname }] : [];
		})
	);
</script>

<div class="space-y-1 text-body-sm">
	<p class="text-neutral-400">
		{links.length ? t('Sources:') : t('No usable provider citations were returned.')}
	</p>
	{#each links as source (source.url)}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- External HTTP(S) citations -->
		<a
			class="flex min-h-touch items-center justify-between gap-3 rounded-lg bg-neutral-800 px-3 py-2"
			href={source.url}
			target="_blank"
			rel="noopener noreferrer"
			aria-label={source.title || source.url}
		>
			<span class="min-w-0 wrap-anywhere">
				<span class="text-primary-300 underline">{source.title || source.url}</span>
				{#if source.title && source.title !== source.url}<span
						class="block text-caption text-neutral-400">{source.host}</span
					>{/if}
			</span>
			<ExternalLink size={16} class="shrink-0 text-neutral-400" />
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/each}
</div>
