<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	let { animate }: { animate: boolean | null } = $props();
	const moving = $derived(animate ?? !prefersReducedMotion.current);

	function decorate(root: HTMLDivElement) {
		if (!moving) return;
		const eye = root.querySelector('.eye')!;
		const signal = root.querySelector('.signal')!;
		const timers = new Set<ReturnType<typeof setTimeout>>();
		let animations: Animation[] = [];
		let sequence = 0;
		function cancel() {
			timers.forEach(clearTimeout);
			timers.clear();
			animations.forEach((animation) => animation.cancel());
			animations = [];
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
					{ duration: 960 }
				)
			);
			later(beat, 8000);
		}

		function pulse() {
			animations = animations.filter((a) => a.playState === 'running');
			const paths = [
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
			const index = sequence++ % paths.length;
			const { width, height } = root.querySelector('.circuit')!.getBoundingClientRect();
			(signal as HTMLElement).style.backgroundColor = ['#00edd5', '#d3a4ff', '#ff237c'][index];
			const points = paths[index];
			const distances = [0];
			for (let i = 1; i < points.length; i++)
				distances.push(
					distances[i - 1] +
						Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
				);
			animations.push(
				signal.animate(
					points.map(([x, y], i) => ({
						transform: `translate(${(x * width) / 480}px, ${(y * height) / 44}px)`,
						offset: distances[i] / distances.at(-1)!,
						opacity: i === 0 || i === points.length - 1 ? 0 : 1
					})),
					{ duration: 4000 }
				)
			);
			later(pulse, 12000);
		}

		function resume() {
			cancel();
			if (!document.hidden) {
				later(beat, 8000);
				later(pulse, 12000);
			}
		}
		document.addEventListener('visibilitychange', resume);
		resume();
		return () => {
			cancel();
			document.removeEventListener('visibilitychange', resume);
		};
	}
</script>

<div class="decoration" aria-hidden="true" {@attach decorate}>
	<svg class="circuit" viewBox="0 0 480 44" preserveAspectRatio="none" fill="none">
		<path
			d="M0 8H78L90 20H145L158 7H224L238 21H312L325 8H480 M0 33H64L72 25H161L173 13H214L228 27H331L342 16H480"
			stroke="#00edd5"
			opacity=".24"
		/>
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
