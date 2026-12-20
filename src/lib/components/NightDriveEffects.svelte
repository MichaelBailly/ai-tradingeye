<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	let { animate }: { animate: boolean | null } = $props();
	const moving = $derived(animate ?? !prefersReducedMotion.current);

	function decorate(root: HTMLDivElement) {
		if (!moving) return;
		const eye = root.querySelector('.eye')!;
		const signal = root.querySelector('.signal')!;
		let timers: ReturnType<typeof setTimeout>[] = [];
		let animations: Animation[] = [];
		let sequence = 0;
		function cancel() {
			timers.forEach(clearTimeout);
			timers = [];
			animations.forEach((animation) => animation.cancel());
			animations = [];
		}
		function later(fn: () => void, ms: number) {
			timers.push(setTimeout(fn, ms));
		}
		function beat() {
			animations = animations.filter((a) => a.playState === 'running');
			animations.push(
				eye.animate(
					[
						{ transform: 'scale(1)', offset: 0 },
						{ transform: 'scale(1.13)', offset: 0.2083 },
						{ transform: 'scale(1)', offset: 0.4583 },
						{ transform: 'scale(1.13)', offset: 0.6667 },
						{ transform: 'scale(1)', offset: 1 }
					],
					{ duration: 960, easing: 'ease-out' }
				)
			);
			later(beat, 8000);
		}
		function pulse() {
			animations = animations.filter((a) => a.playState === 'running');
			signal.setAttribute('stroke', ['#00edd5', '#d3a4ff', '#ff237c'][sequence++ % 3]);
			animations.push(
				signal.animate(
					[
						{ strokeDashoffset: '5', opacity: 1 },
						{ strokeDashoffset: '-105', opacity: 1 }
					],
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
	<svg class="circuit" viewBox="0 0 480 44" fill="none">
		<path
			d="M0 8H78L90 20H145L158 7H224L238 21H312L325 8H480 M0 33H64L72 25H161L173 13H214L228 27H331L342 16H480"
			stroke="#00edd5"
			opacity=".24"
		/>
		<path
			class="signal"
			d="M0 8H78L90 20H145L158 7H224L238 21H312L325 8H480"
			pathLength="100"
			stroke="#00edd5"
			stroke-width="2"
			stroke-dasharray="5 120"
			opacity="0"
		/>
	</svg>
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
	.eye {
		position: absolute;
		right: 2px;
		top: 2px;
	}
</style>
