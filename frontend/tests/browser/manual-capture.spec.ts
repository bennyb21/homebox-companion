import { expect, test } from './fixtures/test';
import { json, verifiedAttachment } from './fixtures/api';
import { createdItem, fieldPreferences } from './fixtures/data';
import { selectLocation, confirmItems, submitItems } from './helpers/scan';
import { readDrafts } from './helpers/recovery';
import { uploadSyntheticPhoto } from '../fullstack/synthetic-photo';

const detect = '/api/tools/vision/detect';
const profile = '00000000-0000-4000-8000-000000000010';
const template = '00000000-0000-4000-8000-000000000020';

test('manual capture preserves native defaults, edits, tags and both photos through recovery and explicit save', async ({
	page,
	api,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	api.on('GET', '/api/settings/field-preferences', () =>
		json({ ...fieldPreferences(), default_tag_id: 'tools' })
	);
	api.on('GET', '/api/tags', () => json([{ id: 'tools', name: 'Tools' }]));
	api.on('GET', '/api/capture-profiles', () =>
		json([{ id: profile, name: 'Part', defaultTemplateId: template }])
	);
	api.on('GET', `/api/capture-profiles/${profile}`, () =>
		json({
			entity_type: { id: profile },
			template: {
				id: template,
				fields: [
					{ name: 'Teilenummer', type: 'text' },
					{ name: 'Zustand', type: 'text', textValue: 'ungeprüft' },
				],
			},
		})
	);
	const created: unknown[] = [];
	api.on('POST', '/api/items', (request) => {
		created.push(request.postDataJSON());
		return json(createdItem('part-1'));
	});
	api.on('POST', '/api/items/part-1/attachments', verifiedAttachment);
	api.on('PUT', '/api/items/part-1', () => json({}));
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await uploadSyntheticPhoto(page);
	await expect(page.getByText('1 item · 2 photos')).toBeVisible();
	await page.getByRole('button', { name: 'Expand options' }).click();
	await page.getByRole('combobox', { name: 'Item type' }).selectOption(profile);
	await page.getByPlaceholder(/Optional: describe/).fill('15 mm per wheel');
	await page.getByLabel('Asset ID', { exact: true }).fill('000-042');
	await page.getByRole('button', { name: 'Fill in manually' }).click();
	const name = page.locator('#review-name');
	await expect(name).toHaveValue('');
	await page.getByRole('button', { name: 'Confirm', exact: true }).click();
	await expect(page.getByText('Enter an item name.', { exact: true }).first()).toBeVisible();
	await name.fill('Spurplatte');
	await expect(page.getByRole('combobox', { name: 'Item type' })).toHaveValue(profile);
	await expect(page.getByLabel('Asset ID', { exact: true })).toHaveValue('000-042');
	await page.getByLabel('Teilenummer', { exact: true }).fill('0007-SYN-A');
	await expect
		.poll(async () => (await readDrafts(page, 'deployment:user:g1'))[0]?.activeReviewDraft)
		.toMatchObject({ name: 'Spurplatte', custom_fields: { Teilenummer: '0007-SYN-A' } });
	await page.reload();
	await page.getByRole('button', { name: 'Resume Session' }).click();
	await expect(name).toHaveValue('Spurplatte');
	await confirmItems(page, 1);
	expect(api.requests.filter((r) => r.method() !== 'GET')).toHaveLength(0);
	await submitItems(page);
	await expect(page).toHaveURL(/\/success$/);
	expect(created).toEqual([
		{
			location_id: 'loc-1',
			items: [
				expect.objectContaining({
					name: 'Spurplatte',
					description: '15 mm per wheel',
					quantity: 1,
					entity_type_id: profile,
					template_id: template,
					custom_fields: { Teilenummer: '0007-SYN-A', Zustand: 'ungeprüft' },
					tag_ids: ['tools'],
				}),
			],
		},
	]);
	expect(api.requests.filter((r) => r.url().endsWith('/attachments'))).toHaveLength(2);
});

test('a 503 still allows manual review of the same photo without retrying', async ({
	page,
	api,
}) => {
	api.on('POST', detect, () => json({ detail: 'Vision offline' }, 503));
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await page.getByRole('button', { name: 'Analyze with AI' }).click();
	await expect(page.getByText(/Vision offline/).first()).toBeVisible();
	await page.getByRole('button', { name: 'Fill in manually' }).click();
	await expect(page.getByRole('button', { name: 'View fullscreen' })).toBeVisible();
	await page.locator('#review-name').fill('Spurplatte');
	await confirmItems(page, 1);
	expect(
		api.requests.filter((r) => r.method() === 'POST').map((r) => new URL(r.url()).pathname)
	).toEqual([detect]);
});

test('a replaced template does not discard photos or submit obsolete defaults', async ({
	page,
	api,
}) => {
	api.on('GET', '/api/capture-profiles', () =>
		json([{ id: profile, name: 'Part', defaultTemplateId: template }])
	);
	api.on('GET', `/api/capture-profiles/${profile}`, () =>
		json({ entity_type: { id: profile }, template: { id: 'replaced', fields: [] } })
	);
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await page.getByRole('button', { name: 'Expand options' }).click();
	const type = page.getByRole('combobox', { name: 'Item type' });
	await type.selectOption(profile);
	const manual = page.getByRole('button', { name: 'Fill in manually' });
	await manual.click();
	await expect(
		page.getByText('Template changed. Select the item type again.', { exact: true })
	).toBeVisible();
	await expect(page.getByAltText('Captured 1', { exact: true })).toBeVisible();
	await type.selectOption('');
	await manual.click();
	await expect(page.locator('#review-name')).toHaveValue('');
	expect(api.requests.filter((r) => r.method() !== 'GET')).toHaveLength(0);
});

for (const missing of ['failed', 'empty']) {
	test(`complete a partial result manually without losing the successful group (${missing})`, async ({
		page,
		api,
	}) => {
		let calls = 0;
		api.on('POST', detect, () =>
			++calls === 1
				? json({ items: [{ name: 'Recognized', quantity: 1 }] })
				: missing === 'failed'
					? json({ detail: 'Failed' }, 503)
					: json({ items: [] })
		);
		await selectLocation(page);
		await page.getByRole('switch', { name: 'One item per photo' }).check();
		await uploadSyntheticPhoto(page);
		await uploadSyntheticPhoto(page);
		await expect(page.getByText('2 items · 2 photos')).toBeVisible();
		await page.getByRole('button', { name: 'Analyze with AI' }).click();
		await page.getByRole('button', { name: 'Fill in missing items' }).click();
		for (let i = 0; i < 2; i++) {
			const name = page.locator('#review-name');
			await expect(name).toBeVisible();
			if ((await name.inputValue()) === '') await name.fill('Manual');
			await page.getByRole('button', { name: 'Confirm', exact: true }).click();
		}
		await expect(page.locator('main h3')).toHaveCount(2);
		expect((await page.locator('main h3').allTextContents()).sort()).toEqual([
			'Manual',
			'Recognized',
		]);
		expect(calls).toBe(2);
	});
}
