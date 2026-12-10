<script lang="ts" generics="T extends DrawingType">
	import { onMount } from 'svelte';
	import type { DrawingType } from '#lib/types/drawings.ts';
	import {
		validateDrawingTemplateName,
		type DrawingStyleByType,
		type DrawingTemplate
	} from '#lib/types/drawingTemplates.ts';
	import { createHttpDrawingTemplateCollection } from '#lib/drawings/templates.ts';

	let {
		type,
		style,
		onApply
	}: {
		type: T;
		style: DrawingStyleByType[T];
		onApply: (template: DrawingTemplate<T>) => void;
	} = $props();

	const collection = createHttpDrawingTemplateCollection();
	const id = $props.id();
	let templates = $state.raw<DrawingTemplate<T>[]>([]);
	let selectedId = $state('');
	let name = $state('');
	let loading = $state(true);
	let saving = $state(false);
	let loadError = $state('');
	let saveError = $state('');
	let status = $state('');
	let renaming = $state(false);
	let renameName = $state('');
	let renameError = $state('');
	let mutating = $state(false);
	let mutationError = $state('');
	let confirmation = $state.raw<{
		action: 'overwrite' | 'delete';
		target: DrawingTemplate<T>;
		style: DrawingStyleByType[T];
	} | null>(null);
	const busy = $derived(saving || mutating);
	const blocked = $derived(loading || busy || renaming || confirmation !== null);
	const selected = $derived(templates.find((template) => template.id === selectedId));

	async function refresh() {
		if (loading && (saving || mutating)) return;
		loading = true;
		loadError = '';
		renaming = false;
		renameError = '';
		try {
			templates = await collection.list(type);
			if (!templates.some((template) => template.id === selectedId)) selectedId = '';
		} catch (error) {
			loadError =
				error instanceof Error
					? error.message
					: 'Unable to load Drawing Templates. Refresh to retry.';
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		void refresh();
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (blocked) return;
		const validated = validateDrawingTemplateName(name);
		if (!validated.ok) {
			saveError = validated.error;
			return;
		}
		saving = true;
		saveError = '';
		status = '';
		try {
			const saved = await collection.create(type, validated.value, style);
			name = '';
			status = `Drawing Template “${saved.name}” saved.`;
			await refresh();
			selectedId = saved.id;
		} catch (error) {
			saveError =
				error instanceof Error ? error.message : 'Unable to save Drawing Template. Please retry.';
		} finally {
			saving = false;
		}
	}

	function requestConfirmation(action: 'overwrite' | 'delete') {
		if (blocked || !selected) return;
		mutationError = '';
		status = '';
		// Snapshot removes proxies; the style prop guarantees the type-specific shape.
		const settings: unknown = $state.snapshot(style);
		confirmation = {
			action,
			target: structuredClone(selected),
			style: structuredClone(settings as DrawingStyleByType[T])
		};
	}

	async function confirmMutation() {
		if (!confirmation || busy) return;
		const intended = confirmation;
		mutating = true;
		mutationError = '';
		try {
			if (intended.action === 'overwrite')
				await collection.overwrite(intended.target, intended.style);
			else await collection.delete(intended.target);
			status = `Drawing Template “${intended.target.name}” ${intended.action === 'overwrite' ? 'overwritten' : 'deleted'}.`;
			confirmation = null;
			await refresh();
			if (intended.action === 'delete') selectedId = '';
		} catch (error) {
			mutationError =
				error instanceof Error ? error.message : 'Unable to change Drawing Template. Please retry.';
			confirmation = null;
		} finally {
			mutating = false;
		}
	}

	function beginRename() {
		if (!selected || blocked) return;
		renameName = selected.name;
		renameError = '';
		saveError = '';
		status = '';
		renaming = true;
	}

	async function rename(event: SubmitEvent) {
		event.preventDefault();
		if (!renaming || !selected || loading || busy || confirmation !== null) return;
		status = '';
		const validated = validateDrawingTemplateName(renameName);
		if (!validated.ok) {
			renameError = validated.error;
			return;
		}
		saving = true;
		renameError = '';
		try {
			const renamed = await collection.rename(selected, validated.value);
			renaming = false;
			status = `Drawing Template renamed to “${renamed.name}”.`;
			await refresh();
			selectedId = renamed.id;
		} catch (error) {
			renameError =
				error instanceof Error ? error.message : 'Unable to rename Drawing Template. Please retry.';
		} finally {
			saving = false;
		}
	}

	function apply() {
		if (selected && !blocked) onApply(structuredClone(selected));
	}
</script>

<section aria-labelledby="{id}-heading" class="space-y-2 border-b border-[#2a2e39] pb-4">
	<div class="flex items-center justify-between gap-2">
		<h3 id="{id}-heading" class="text-[11px] font-semibold tracking-wider text-[#787b86] uppercase">
			Drawing Templates
		</h3>
		<button
			type="button"
			onclick={refresh}
			disabled={loading || busy || confirmation !== null}
			class="text-[#90b4ff] disabled:opacity-50"
		>
			Refresh templates
		</button>
	</div>
	{#if loading}<p role="status">Loading Drawing Templates…</p>
	{:else if loadError}<p role="alert" class="text-[#ef5350]">{loadError}</p>
	{:else if templates.length === 0}<p class="text-[#787b86]">
			No Drawing Templates yet. Save the current settings to create one.
		</p>{/if}
	{#if templates.length > 0}
		<div class="flex gap-2">
			<select
				aria-label="Drawing Template"
				bind:value={selectedId}
				disabled={blocked}
				class="min-w-0 flex-1 rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-xs text-white"
			>
				<option value="">Choose a template</option>
				{#each templates as template (template.id)}<option value={template.id}>
						{template.name}
					</option>{/each}
			</select>
			<button
				type="button"
				onclick={apply}
				disabled={!selected || blocked}
				class="rounded bg-[#2962ff] px-2 py-1 text-white disabled:opacity-50"
			>
				Apply template
			</button>
		</div>
		<button
			type="button"
			onclick={beginRename}
			disabled={!selected || blocked}
			class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
		>
			Rename template
		</button>
		<div class="flex gap-2">
			<button
				type="button"
				onclick={() => requestConfirmation('overwrite')}
				disabled={!selected || blocked}
				class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
			>
				Overwrite template
			</button>
			<button
				type="button"
				onclick={() => requestConfirmation('delete')}
				disabled={!selected || blocked}
				class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
			>
				Delete template
			</button>
		</div>
	{/if}
	{#if confirmation}
		<div
			role="alertdialog"
			aria-label="{confirmation.action === 'overwrite'
				? 'Overwrite'
				: 'Delete'} Drawing Template “{confirmation.target.name}”?"
			class="space-y-2 rounded border border-[#787b86] p-3"
		>
			<p>
				{confirmation.action === 'overwrite' ? 'Overwrite' : 'Delete'} Drawing Template “{confirmation
					.target.name}”?
			</p>
			<p class="text-[#b2b5be]">
				{confirmation.action === 'overwrite'
					? 'Replace its saved settings with the current Drawing settings.'
					: 'Remove this saved template.'}
			</p>
			<div class="flex gap-2">
				<button
					type="button"
					onclick={confirmMutation}
					disabled={busy}
					class="rounded bg-[#2962ff] px-2 py-1 text-white disabled:opacity-50"
				>
					{confirmation.action === 'overwrite' ? 'Confirm overwrite' : 'Confirm delete'}
				</button>
				<button
					type="button"
					onclick={() => (confirmation = null)}
					disabled={busy}
					class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
				>
					Cancel
				</button>
			</div>
		</div>
	{/if}
	{#if mutationError}<p role="alert" class="text-[#ef5350]">{mutationError}</p>{/if}
	{#if renaming && selected}
		<form onsubmit={rename} class="space-y-2" novalidate>
			<label for="{id}-rename">Rename “{selected.name}”</label>
			<div class="flex gap-2">
				<input
					id="{id}-rename"
					aria-label="New Drawing Template name"
					type="text"
					bind:value={renameName}
					disabled={busy}
					class="min-w-0 flex-1 rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-xs text-white"
				/>
				<button
					type="submit"
					disabled={busy}
					class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
				>
					{saving ? 'Renaming…' : 'Save name'}
				</button>
				<button
					type="button"
					onclick={() => {
						renaming = false;
						renameError = '';
					}}
					disabled={busy}
					class="text-[#90b4ff] disabled:opacity-50"
				>
					Cancel rename
				</button>
			</div>
		</form>
	{/if}
	{#if renameError}<p role="alert" class="text-[#ef5350]">{renameError}</p>{/if}
	<form onsubmit={save} class="flex gap-2" novalidate>
		<input
			aria-label="Drawing Template name"
			type="text"
			bind:value={name}
			disabled={busy || renaming || confirmation !== null}
			placeholder="Template name"
			class="min-w-0 flex-1 rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-xs text-white"
		/>
		<button
			type="submit"
			disabled={blocked}
			class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
		>
			{saving ? 'Saving…' : 'Save as template'}
		</button>
	</form>
	{#if saveError}<p role="alert" class="text-[#ef5350]">{saveError}</p>{/if}
	{#if status}<p role="status" class="text-[#90b4ff]">{status}</p>{/if}
</section>
