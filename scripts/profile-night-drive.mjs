import {
	parseProfileArgs,
	profileUsage,
	runFixtureProfile
} from './profile-night-drive-control.mjs';

try {
	const options = parseProfileArgs(process.argv.slice(2));
	if (options.help) {
		process.stdout.write(profileUsage());
	} else if (options.fixture) {
		process.exitCode = await runFixtureProfile(options);
	} else {
		process.argv = [
			process.argv[0],
			process.argv[1],
			options.output,
			...(options.diagnostic ? ['--diagnostic'] : []),
			...(options.resume ? ['--resume'] : [])
		];
		await import('./profile-night-drive-live.mjs');
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 2;
}
