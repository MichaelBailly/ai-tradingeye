<script lang="ts">
	import SettingsGearIcon from './SettingsGearIcon.svelte';
	import LockIcon from './LockIcon.svelte';

	type Content =
		| { icon: 'settings' | 'delete'; label?: never; pressed?: never; accessibleName: string }
		| { icon: 'lock'; label?: never; pressed: boolean; accessibleName: string }
		| { icon?: never; label: string; pressed?: boolean; accessibleName?: never };
	let {
		icon,
		label,
		pressed,
		accessibleName,
		tooltip,
		disabled = false,
		onclick,
		testId
	}: Content & {
		tooltip?: string;
		disabled?: boolean;
		onclick: () => void;
		testId?: string;
	} = $props();
</script>

<span title={tooltip ?? accessibleName}>
	<button
		type="button"
		class={{ delete: icon === 'delete', text: !icon }}
		aria-label={accessibleName ?? label}
		aria-pressed={pressed}
		{disabled}
		{onclick}
		data-testid={testId}
	>
		{#if icon === 'settings'}
			<SettingsGearIcon />
		{:else if icon === 'lock'}
			<LockIcon locked={pressed} />
		{:else if icon === 'delete'}
			<svg
				width="16"
				height="16"
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				stroke-width="1.4"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.5 8.5h5l.5-8.5" />
			</svg>
		{:else}
			{label}
		{/if}
	</button>
</span>

<style>
	span {
		display: flex;
		flex: none;
	}
	button.text {
		padding-inline: 8px;
	}
	button {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: none;
		height: 28px;
		min-width: 28px;
		border-radius: 4px;
		color: var(--ui-text, #d1d4dc);
	}
	button :global(svg) {
		width: 16px;
		height: 16px;
	}
	button:enabled:where(:hover, :focus-visible) {
		background: var(--ui-divider, #2a2e39);
	}
	button[aria-pressed='true'] {
		background: var(--ui-accent, #2962ff);
		color: white;
	}
	button:disabled {
		opacity: 0.5;
	}
	button.delete:enabled:is(:hover, :focus-visible) {
		color: #ef5350;
		background: #ef535033;
	}
</style>
