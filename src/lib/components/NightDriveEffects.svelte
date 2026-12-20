<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	let { animate }: { animate: boolean | null } = $props();
	const moving = $derived(animate ?? !prefersReducedMotion.current);

	const circuitPaths = [
		[
			[0, 8],
			[78, 8],
			[90, 20],
			[145, 20],
			[158, 7],
			[224, 7],
			[238, 21],
			[312, 21],
			[325, 8],
			[480, 8]
		],
		[
			[0, 33],
			[64, 33],
			[72, 25],
			[161, 25],
			[173, 13],
			[214, 13],
			[228, 27],
			[331, 27],
			[342, 16],
			[480, 16]
		],
		[
			[480, 34],
			[402, 34],
			[392, 24],
			[350, 24],
			[336, 38],
			[207, 38],
			[194, 25],
			[178, 25],
			[165, 38],
			[0, 38]
		]
	];
	function decorate(root: HTMLDivElement) {
		if (!moving) return;
		const eye = root.querySelector('.eye')!;
		const signal = root.querySelector<HTMLElement>('.signal')!;
		// Lifecycle bookkeeping, not rendered state.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- Handles are nonreactive cleanup bookkeeping.
		const timers = new Set<ReturnType<typeof setTimeout>>();
		let animations: Animation[] = [];
		let sequence = 0;
		let windowVisible = true;
		function cancel() {
			timers.forEach(clearTimeout);
			timers.clear();
			animations.forEach((animation) => animation.cancel());
			animations = [];
			signal.style.opacity = '0';
		}
		function later(fn: () => void, ms: number) {
			const timer = setTimeout(() => {
				timers.delete(timer);
				fn();
			}, ms);
			timers.add(timer);
		}
		function beat() {
			animations = animations.filter((a) => a.playState === 'running');
			animations.push(
				eye.animate(
					[
						{ transform: 'scale(1)', offset: 0, easing: 'ease-out' },
						{ transform: 'scale(1.13)', offset: 0.2083, easing: 'ease-out' },
						{ transform: 'scale(1)', offset: 0.4583, easing: 'ease-out' },
						{ transform: 'scale(1.13)', offset: 0.6667, easing: 'ease-out' },
						{ transform: 'scale(1)', offset: 1 }
					],
					{ duration: 960, easing: 'steps(24, end)' }
				)
			);
			later(beat, 8000);
		}

		function pulse() {
			animations = animations.filter((a) => a.playState === 'running');

			const index = sequence++ % circuitPaths.length;
			const { width, height } = root.querySelector('.circuit')!.getBoundingClientRect();
			signal.style.backgroundColor = ['#00edd5', '#d3a4ff', '#ff237c'][index];
			const points = circuitPaths[index];
			const distances = [0];
			for (let i = 1; i < points.length; i++)
				distances.push(
					distances[i - 1] +
						Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
				);

			// A bounded 10Hz signal avoids keeping full-window compositing at 60Hz.
			// The eye retains its original smooth, brief double beat.
			const start = performance.now();
			function advance() {
				const fraction = Math.min(1, (performance.now() - start) / 4000);
				if (fraction >= 1) {
					signal.style.opacity = '0';
					return;
				}
				const distance = fraction * distances.at(-1)!;
				let segment = 1;
				while (segment < distances.length - 1 && distances[segment] < distance) segment++;
				const ratio =
					(distance - distances[segment - 1]) / (distances[segment] - distances[segment - 1]);
				const x = points[segment - 1][0] + (points[segment][0] - points[segment - 1][0]) * ratio;
				const y = points[segment - 1][1] + (points[segment][1] - points[segment - 1][1]) * ratio;
				signal.style.transform = `translate(${(x * width) / 480}px, ${(y * height) / 44}px)`;
				signal.style.opacity = String(Math.min(1, fraction * 10, (1 - fraction) * 10));
				later(advance, 100);
			}
			advance();
			later(pulse, 12000);
		}

		function resume() {
			cancel();
			if (windowVisible && !document.hidden) {
				later(beat, 8000);
				later(pulse, 12000);
			}
		}
		const stopWindowVisibility = window.desktop?.onWindowVisibility((visible) => {
			windowVisible = visible;
			resume();
		});
		document.addEventListener('visibilitychange', resume);
		resume();
		return () => {
			cancel();
			document.removeEventListener('visibilitychange', resume);
			stopWindowVisibility?.();
		};
	}
</script>

<div class="decoration" aria-hidden="true" {@attach decorate}>
	<svg class="circuit" viewBox="0 0 480 44" preserveAspectRatio="none" fill="none">
		{#each circuitPaths as points, i (i)}
			<path
				d={points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')}
				stroke={['#00edd5', '#d3a4ff', '#ff237c'][i]}
				opacity=".24"
			/>
		{/each}
	</svg>
	<div class="signal"></div>
	<svg
		class="eye"
		width="32"
		height="20"
		viewBox="0 0 40 24"
		fill="none"
		stroke="#00edd5"
		stroke-width="2.6"
		><path d="M1 12Q20 -8 39 12Q20 32 1 12Z" /><path
			d="M8 12H14L18 6L22 18L26 12H32"
			stroke="#ff237c"
		/></svg
	>
</div>

<style>
	.decoration {
		pointer-events: none;
		position: absolute;
		bottom: 4px;
		right: 12px;
		height: 24px;
		width: min(45%, 480px);
		contain: strict;
		z-index: 1;
	}
	.circuit {
		position: absolute;
		width: calc(100% - 60px);
		height: 24px;
		left: 0;
		top: 0;
	}
	.signal {
		position: absolute;
		left: 0;
		top: 0;
		width: 7px;
		height: 2px;
		opacity: 0;
		border-radius: 2px;
		box-shadow: 0 0 4px #00edd580;
	}
	.eye {
		position: absolute;
		right: 2px;
		top: 2px;
	}
</style>
