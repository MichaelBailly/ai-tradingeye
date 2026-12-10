<script lang="ts" generics="T extends string | number">
	interface SegmentedOption<V> {
		readonly value: V;
		readonly label: string;
		readonly testId?: string;
	}

	interface Props {
		label: string;
		options: readonly SegmentedOption<T>[];
		value: T;
		onChange: (value: T) => void;
	}

	let { label, options, value, onChange }: Props = $props();
</script>

<div class="flex items-center gap-1.5" role="group" aria-label={label}>
	{#each options as option (option.value)}
		{@const active = value === option.value}
		<button
			type="button"
			data-testid={option.testId}
			aria-pressed={active}
			onclick={() => onChange(option.value)}
			class="flex-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6] {active
				? 'border-[#2962ff] bg-[#2962ff]/25 text-white'
				: 'border-[#363a45] bg-[#131722] text-[#787b86] hover:border-[#4b5162] hover:text-[#d1d4dc]'}"
		>
			{option.label}
		</button>
	{/each}
</div>
