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
	const selected = $derived(templates.find((template) => template.id === selectedId));

	async function refresh() {
		if (saving && loading) return;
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
		if (saving || loading || renaming) return;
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

	function beginRename() {
		if (!selected || saving || loading) return;
		renameName = selected.name;
		renameError = '';
		saveError = '';
		status = '';
		renaming = true;
	}

	async function rename(event: SubmitEvent) {
		event.preventDefault();
		if (!selected || saving || loading) return;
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
		if (selected) onApply(structuredClone(selected));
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
			disabled={loading || saving}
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
				disabled={loading || saving || renaming}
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
				disabled={!selected || loading || saving || renaming}
				class="rounded bg-[#2962ff] px-2 py-1 text-white disabled:opacity-50"
			>
				Apply template
			</button>
		</div>
		<button
			type="button"
			onclick={beginRename}
			disabled={!selected || loading || saving || renaming}
			class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
		>
			Rename template
		</button>
	{/if}
	{#if renaming && selected}
		<form onsubmit={rename} class="space-y-2" novalidate>
			<label for="{id}-rename">Rename “{selected.name}”</label>
			<div class="flex gap-2">
				<input
					id="{id}-rename"
					aria-label="New Drawing Template name"
					type="text"
					bind:value={renameName}
					disabled={saving}
					class="min-w-0 flex-1 rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-xs text-white"
				/>
				<button
					type="submit"
					disabled={saving}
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
					disabled={saving}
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
			disabled={saving || renaming}
			placeholder="Template name"
			class="min-w-0 flex-1 rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-xs text-white"
		/>
		<button
			type="submit"
			disabled={saving || loading || renaming}
			class="rounded border border-[#363a45] px-2 py-1 disabled:opacity-50"
		>
			{saving ? 'Saving…' : 'Save as template'}
		</button>
	</form>
	{#if saveError}<p role="alert" class="text-[#ef5350]">{saveError}</p>{/if}
	{#if status}<p role="status" class="text-[#90b4ff]">{status}</p>{/if}
</section>
