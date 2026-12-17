import { test, expect } from './fixtures/test';
import { json } from './fixtures/api';

test('saved-item research omits attestation and shows incomplete diagnostic without automatic work', async ({
	page,
	api,
}) => {
	let queued = false;
	api.on('GET', '/api/items', () => json([{ id: 'part-1', name: 'Synthetic part' }]));
	api.on('GET', '/api/research/jobs', () =>
		json(
			queued
				? [
						{
							id: 'job-1',
							item: 'part-1',
							state: 'failed',
							result: {
								research: {
									status: 'failed',
									sources: [],
									diagnostic: {
										code: 'response_incomplete',
										stage: 'response',
										message: 'Output budget reached.',
									},
								},
								proposals: [],
							},
						},
					]
				: []
		)
	);
	api.on('POST', '/api/research/jobs', (r) => {
		expect(r.postDataJSON()).toEqual({ item_id: 'part-1', idempotency_key: expect.any(String) });
		queued = true;
		return json({ id: 'job-1' });
	});
	await page.goto('/research');
	await expect(page.getByText(/OpenAI research · API costs may apply/)).toBeVisible();
	await expect(page.getByRole('checkbox')).toHaveCount(0);
	expect(api.requests.filter((r) => r.method() === 'POST')).toHaveLength(0);
	await page.getByRole('combobox', { name: 'Saved item', exact: true }).selectOption('part-1');
	await expect(page.getByLabel('Exact part/model number')).toHaveCount(0);
	await page.getByRole('button', { name: 'Research this item', exact: true }).click();
	await expect(page.getByText(/Research incomplete/)).toBeVisible();
	await expect(page.getByText('response_incomplete', { exact: true })).not.toBeVisible();
	await page.getByText('Diagnostic details', { exact: true }).click();
	await expect(page.getByText('response_incomplete', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Apply selected to Homebox' })).toHaveCount(0);
	expect(api.requests.filter((r) => r.method() === 'POST')).toHaveLength(1);
});

test('otherwise identical saved items remain distinguishable without guessing or making a lookup', async ({
	page,
	api,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const items = ['a1', 'a2'].map((suffix) => ({
		id: `same-prefix-${suffix}`,
		name: 'Spurplatte',
		parentName: 'Garage · Schrank 3 · Ersatzteile für die Hinterachse',
	}));
	api.on('GET', '/api/items', () =>
		json([...items, { id: 'unique', name: 'Drehmomentschlüssel' }])
	);
	api.on('GET', '/api/research/jobs', () =>
		json([{ id: 'job-2', state: 'queued', item: items[1].id, result: null }])
	);
	await page.goto('/research');
	const picker = page.getByRole('combobox', { name: 'Saved item' });
	const options = picker.getByRole('option');
	await expect(options).toHaveCount(4);
	const labels = await options.allTextContents();
	expect(labels[1]).toMatch(/Spurplatte.*Garage.*a1$/);
	expect(labels[2]).toMatch(/Spurplatte.*Garage.*a2$/);
	expect(labels[3]).toBe('Drehmomentschlüssel');
	await picker.selectOption({ label: labels[1] });
	await expect(picker).toHaveValue(items[0].id);
	const preview = page.locator('p').filter({ hasText: labels[1] });
	await expect(preview).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
	await expect(page.getByRole('heading', { name: labels[2], exact: true })).toBeVisible();
	expect(api.requests.filter((r) => r.method() !== 'GET')).toHaveLength(0);
});
