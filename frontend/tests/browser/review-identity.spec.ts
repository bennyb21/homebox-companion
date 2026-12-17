import { test, expect } from './fixtures/test';
import { json } from './fixtures/api';
import { selectLocation, analyzePhotos, uploadPhoto } from './helpers/scan';

for (const viewport of [
	{ width: 360, height: 740 },
	{ width: 412, height: 850 },
	{ width: 1440, height: 900 },
]) {
	test(`review shows identity above the action bar at ${viewport.width}px`, async ({
		page,
		api,
	}) => {
		await page.setViewportSize(viewport);
		const name = 'Spurverbreiterung, 15 mm pro Rad';
		const partLabel = viewport.width === 1440 ? 'Part number (OEM)' : 'Teilenummer';
		const profile = '00000000-0000-4000-8000-000000000010';
		api.on('GET', '/api/capture-profiles', () => json([{ id: profile, name: 'Ersatzteil' }]));
		api.on('POST', '/api/tools/vision/detect', () =>
			json({
				items: [
					{
						name,
						quantity: 2,
						entity_type_id: profile,
						template_id: '00000000-0000-4000-8000-000000000020',
						model_number: 'MX',
						custom_fields: { [partLabel]: '0007-SYN-A' },
					},
				],
			})
		);
		await selectLocation(page);
		await uploadPhoto(page);
		await analyzePhotos(page);
		const title = page.locator('#review-name');
		const photo = page.getByRole('button', { name: 'View fullscreen', exact: true });
		const identifier = page.getByRole('button', { name: `${partLabel} 0007-SYN-A`, exact: true });
		const type = page.getByRole('combobox', { name: 'Item type', exact: true });
		await expect(title).toHaveValue(name);
		await expect(type).toHaveValue(profile);
		await expect(page.getByText('Saved', { exact: true })).toBeVisible();
		await page.evaluate(async () => {
			await document.fonts.ready;
		});
		const footer = await page.locator('.bottom-nav-offset.fixed').boundingBox();
		for (const field of [
			title,
			page.locator('#review-quantity'),
			type,
			photo,
			identifier,
			page.getByText('Storage', { exact: true }),
		]) {
			await expect(field).toBeInViewport({ ratio: 1 });
			const box = await field.boundingBox();
			expect(box!.y + box!.height).toBeLessThanOrEqual(footer!.y);
		}
		expect(await page.evaluate(() => window.scrollY)).toBe(0);
		expect(
			await title.evaluate((node) => node.scrollHeight - node.clientHeight)
		).toBeLessThanOrEqual(2);
		if (viewport.width >= 1024)
			expect((await photo.boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x);
		await photo.click();
		const preview = page.getByRole('dialog', { name: 'View fullscreen' });
		await expect(preview).toBeVisible();
		expect((await preview.locator('img').boundingBox())!.width).toBeGreaterThan(
			(await photo.boundingBox())!.width
		);
		await page.keyboard.press('Escape');
		await expect(photo).toBeFocused();
		await identifier.click();
		const part = page.getByLabel(partLabel, { exact: true });
		await expect(part).toBeFocused();
		await part.fill('0007-SYN-B');
		await expect(
			page.getByRole('button', { name: `${partLabel} 0007-SYN-B`, exact: true })
		).toBeVisible();
		await expect(title).toHaveValue(name);
		await part.fill('');
		await page.getByRole('button', { name: /Model Number.*MX/ }).click();
		await expect(page.locator('#review-model')).toBeFocused();
	});
}

test('narrow summary distinguishes long variant names and keeps the selected item when editing', async ({
	page,
	api,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const names = [
		'Drehmomentschlüssel 1/2 Zoll, 20–100 Nm',
		'Drehmomentschlüssel 1/2 Zoll, 60–300 Nm',
	];
	api.on('POST', '/api/tools/vision/detect', () =>
		json({
			items: names.map((name, i) => ({
				name,
				quantity: 1,
				manufacturer: 'Musterwerk',
				model_number: `MX-${i}`,
				custom_fields: i ? { 'Part number (OEM)': '0007-SYN-B' } : {},
			})),
		})
	);
	await selectLocation(page);
	await uploadPhoto(page);
	await analyzePhotos(page);
	for (const name of names) {
		await expect(page.locator('#review-name')).toHaveValue(name);
		await page.getByRole('button', { name: 'Confirm', exact: true }).click();
	}
	await expect(page).toHaveURL(/\/summary$/);
	for (const name of names) {
		const title = page.getByRole('heading', { name, exact: true });
		await expect(title).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		expect(
			await title.evaluate(
				(node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight
			)
		).toBe(true);
	}
	await expect(page.getByText('Musterwerk', { exact: true })).toHaveCount(2);
	await expect(page.getByText('Model Number: MX-0', { exact: true })).toBeVisible();
	await expect(page.getByText('Part number (OEM): 0007-SYN-B', { exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
	await page.getByRole('button', { name: 'Edit item', exact: true }).nth(1).click();
	await expect(page.locator('#review-name')).toHaveValue(names[1]);
	expect(api.requests.filter((r) => r.method() !== 'GET')).toHaveLength(1);
});
