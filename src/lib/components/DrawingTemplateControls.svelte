<script lang="ts" generics="T extends DrawingType">
	import { onMount } from 'svelte';
	import type { DrawingType } from '#lib/types/drawings.ts';
	import {
		validateDrawingTemplateName,
		type DrawingStyleByType,
		type DrawingTemplate
	} from '#lib/types/drawingTemplates.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import { createIpcDrawingTemplateCollection } from '#lib/ipc/client.ts';

	let {
		type,
		style,
		onApply,
		readOnly = false,
		collection = createIpcDrawingTemplateCollection()
	}: {
		readOnly?: boolean;
		type: T;
		style: DrawingStyleByType[T];
		onApply: (template: DrawingTemplate<T>) => void;
		collection?: DrawingTemplateCollection;
	} = $props();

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
			const settings: unknown = $state.snapshot(style);
			const saved = await collection.create(
				type,
				validated.value,
				structuredClone(settings as DrawingStyleByType[T])
			);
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
		confirmation = {
			action,
			target: structuredClone(selected)
		};
	}

	async function confirmMutation() {
		if (!confirmation || busy) return;
		const intended = confirmation;
		mutating = true;
		mutationError = '';
		try {
			if (intended.action === 'overwrite') {
				// Capture the displayed settings now, retaining the confirmed target and revision.
				const settings: unknown = $state.snapshot(style);
				await collection.overwrite(
					intended.target,
					structuredClone(settings as DrawingStyleByType[T])
				);
			} else await collection.delete(intended.target);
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
		if (selected && !blocked && !readOnly) onApply(structuredClone(selected));
	}
</script>

<section
	aria-labelledby="{id}-heading"
	class="space-y-2 border-b border-[var(--ui-divider,#2a2e39)] pb-3"
>
	<div class="flex items-center justify-between gap-2">
		<h3
			id="{id}-heading"
			class="text-[11px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
		>
			Drawing Templates
		</h3>
		<button
			type="button"
			onclick={refresh}
			disabled={loading || busy || confirmation !== null}
			class="text-[11px] text-[#90b4ff] transition-colors hover:text-white disabled:opacity-50"
		>
			Refresh templates
		</button>
	</div>
	{#if loading}
		<p role="status" class="text-[11px] text-[var(--ui-muted,#787b86)]">
			Loading Drawing Templates…
		</p>
	{:else if loadError}
		<p role="alert" class="text-[11px] text-[#ef5350]">{loadError}</p>
	{:else if templates.length === 0}
		<p class="text-[11px] text-[var(--ui-muted,#787b86)]">
			No Drawing Templates yet. Save the current settings to create one.
		</p>
	{/if}
	{#if templates.length > 0}
		<div class="flex items-center gap-1.5">
			<select
				aria-label="Drawing Template"
				bind:value={selectedId}
				disabled={blocked}
				class="min-w-0 flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none disabled:opacity-50"
			>
				<option value="">Choose a template</option>
				{#each templates as template (template.id)}
					<option value={template.id}>{template.name}</option>
				{/each}
			</select>
			<button
				type="button"
				onclick={apply}
				disabled={!selected || blocked || readOnly}
				class="shrink-0 rounded bg-[var(--ui-accent,#2962ff)] px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[var(--ui-accent-hover,#1e53e5)] disabled:cursor-not-allowed disabled:opacity-40"
			>
				Apply template
			</button>
		</div>
		<div class="flex items-center gap-1.5">
			<button
				type="button"
				onclick={beginRename}
				disabled={!selected || blocked}
				class="flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 text-[11px] text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
			>
				Rename template
			</button>
			<button
				type="button"
				onclick={() => requestConfirmation('overwrite')}
				disabled={!selected || blocked}
				class="flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 text-[11px] text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
			>
				Overwrite template
			</button>
			<button
				type="button"
				onclick={() => requestConfirmation('delete')}
				disabled={!selected || blocked}
				class="flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 text-[11px] text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[#ef5350]/60 hover:text-[#ef5350] disabled:cursor-not-allowed disabled:opacity-40"
			>
				Delete template
			</button>
		</div>
	{/if}
	{#if confirmation}
		{@const isDelete = confirmation.action === 'delete'}
		<div
			role="alertdialog"
			aria-label="{isDelete ? 'Delete' : 'Overwrite'} Drawing Template “{confirmation.target
				.name}”?"
			class="space-y-2 rounded border p-2.5 {isDelete
				? 'border-[#ef5350]/50 bg-[#ef5350]/10'
				: 'border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)]'}"
		>
			<p class="font-medium text-white">
				{isDelete ? 'Delete' : 'Overwrite'} Drawing Template “{confirmation.target.name}”?
			</p>
			<p class="text-[11px] text-[var(--ui-secondary,#b2b5be)]">
				{isDelete
					? 'Remove this saved template.'
					: 'Replace its saved settings with the current Drawing settings.'}
			</p>
			<div class="flex gap-2">
				<button
					type="button"
					onclick={confirmMutation}
					disabled={busy}
					class="rounded px-2.5 py-1 text-[11px] font-medium text-white transition-colors disabled:opacity-50 {isDelete
						? 'bg-[#ef5350] hover:bg-[#d32f2f]'
						: 'bg-[var(--ui-accent,#2962ff)] hover:bg-[var(--ui-accent-hover,#1e53e5)]'}"
				>
					{isDelete ? 'Confirm delete' : 'Confirm overwrite'}
				</button>
				<button
					type="button"
					onclick={() => (confirmation = null)}
					disabled={busy}
					class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-2.5 py-1 text-[11px] text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white disabled:opacity-50"
				>
					Cancel
				</button>
			</div>
		</div>
	{/if}
	{#if mutationError}
		<p role="alert" class="text-[11px] text-[#ef5350]">{mutationError}</p>
	{/if}
	{#if renaming && selected}
		<form onsubmit={rename} class="space-y-1.5" novalidate>
			<label for="{id}-rename" class="block text-[11px] text-[var(--ui-secondary,#b2b5be)]">
				Rename “{selected.name}”
			</label>
			<div class="flex items-center gap-1.5">
				<input
					id="{id}-rename"
					aria-label="New Drawing Template name"
					type="text"
					bind:value={renameName}
					disabled={busy}
					class="min-w-0 flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
				/>
				<button
					type="submit"
					disabled={busy}
					class="shrink-0 rounded bg-[var(--ui-accent,#2962ff)] px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[var(--ui-accent-hover,#1e53e5)] disabled:opacity-50"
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
					class="shrink-0 text-[11px] text-[#90b4ff] hover:text-white disabled:opacity-50"
				>
					Cancel rename
				</button>
			</div>
		</form>
	{/if}
	{#if renameError}
		<p role="alert" class="text-[11px] text-[#ef5350]">{renameError}</p>
	{/if}
	<form onsubmit={save} class="flex items-center gap-1.5" novalidate>
		<input
			aria-label="Drawing Template name"
			type="text"
			bind:value={name}
			disabled={busy || renaming || confirmation !== null}
			placeholder="Template name"
			class="min-w-0 flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none disabled:opacity-50"
		/>
		<button
			type="submit"
			disabled={blocked}
			class="shrink-0 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-[11px] font-medium text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
		>
			{saving ? 'Saving…' : 'Save as template'}
		</button>
	</form>
	{#if saveError}
		<p role="alert" class="text-[11px] text-[#ef5350]">{saveError}</p>
	{/if}
	{#if status}
		<p role="status" class="text-[11px] text-[#90b4ff]">{status}</p>
	{/if}
</section>
