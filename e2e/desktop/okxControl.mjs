import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';
export async function setOkxMode(mode, host) {
	const response = await fetch(process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/mode', {
		method: 'POST',
		body: JSON.stringify({ mode, host })
	});
	assert.equal(response.status, 200);
}

export async function switchRegion(label) {
	await $('[data-testid="settings-btn"]').click();
	await $('button=Data Providers').click();
	await $('button=' + label).click();
	await browser.keys('Escape');
}
