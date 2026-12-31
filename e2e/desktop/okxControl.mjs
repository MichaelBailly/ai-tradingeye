import assert from 'node:assert/strict';
import process from 'node:process';
export async function setOkxMode(mode) {
	const response = await fetch(process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/mode', {
		method: 'POST',
		body: JSON.stringify({ mode })
	});
	assert.equal(response.status, 200);
}
