import { test, expect } from './fixtures/test';
import { json } from './fixtures/api';
import { selectLocation, analyzePhotos } from './helpers/scan';
import { readDrafts } from './helpers/recovery';
import { uploadSyntheticPhoto } from '../fullstack/synthetic-photo';

test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

test('mobile review: compare before citations, then revisit without repeating research', async ({
	page,
	api,
}) => {
	api.on('GET', '/api/research/capabilities', () => json({ enabled: true }));
	api.on('POST', '/api/tools/vision/detect', () =>
		json({
			items: ['First', 'Second', 'Third'].map((name) => ({
				name,
				quantity: 1,
				entity_type_id: '00000000-0000-4000-8000-000000000010',
				template_id: '00000000-0000-4000-8000-000000000020',
				custom_fields: { 'Part number': `007-${name}` },
			})),
		})
	);
	const sources = Array.from({ length: 8 }, (_, index) => ({
		title: `Technical documentation and specifications for the wheel spacer series, part ${index}`,
		url: `https://example.org/parts/${index}`,
	}));
	api.on('POST', '/api/research/lookups', () =>
		json({
			id: 'job',
			result: { status: 'matched', sources, ambiguity: '' },
			proposals: [
				{
					name: 'Manufacturer',
					target: 'manufacturer',
					current: '',
					value: 'Musterwerk',
					source_urls: [],
					evidence: '',
				},
			],
		})
	);
	api.on('POST', '/api/research/lookups/job/apply', (req) =>
		json({ patch: {}, item_patch: { manufacturer: req.postDataJSON().edits[0] } })
	);
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await analyzePhotos(page);
	const button = (name: string) => page.getByRole('button', { name, exact: true });
	const name = page.locator('#review-name');
	const prev = button('Previous item');
	const confirm = button('Confirm');
	await expect(prev).toHaveCount(0);
	await name.fill('Manual first');
	await confirm.tap();
	await expect(name).toHaveValue('Second');
	await button('Research this item').tap();
	const row = page.locator('[data-proposal-index="0"]');
	const value = row.getByLabel('Manufacturer', { exact: true });
	await expect(value).toHaveValue('Musterwerk');
	const panel = page.locator('#product-research');
	await expect(panel.getByRole('heading', { name: 'Second', exact: true })).toBeInViewport();
	await expect(panel.getByText('Part number: 007-Second', { exact: true })).toBeInViewport();
	await expect
		.poll(() =>
			value.evaluate((el) => {
				const rect = el.getBoundingClientRect();
				return (
					rect.bottom <=
						document.querySelector('.bottom-nav-offset.fixed')!.getBoundingClientRect().top &&
					el === document.elementFromPoint(rect.x + 10, rect.y + 10)
				);
			})
		)
		.toBe(true);
	await expect(page.getByRole('link', { name: sources[7].title, exact: true })).toBeVisible();
	await expect(prev).toHaveCount(0);
	await row.getByText('Manufacturer', { exact: true }).tap();
	await expect(row.getByRole('checkbox', { name: 'Adopt Manufacturer' })).toBeChecked();
	await expect(page.getByText('1 of 1 selected', { exact: true })).toBeVisible();
	await expect(button('Discard suggestions')).toBeInViewport({ ratio: 1 });
	await button('Adopt 1 field').tap();
	await expect(page.locator('#review-manufacturer')).toHaveValue('Musterwerk');
	await expect(name).toHaveValue('Second');
	await prev.tap();
	await expect(name).toHaveValue('Manual first');
	await expect.poll(async () => (await readDrafts(page))[0]?.confirmedItems).toEqual([]);
	await page.reload();
	await button('Resume Session').click();
	await expect(name).toHaveValue('Manual first');
	await name.fill('Revised first');
	await confirm.tap();
	await expect(name).toHaveValue('Second');
	await expect(page.locator('#review-manufacturer')).toHaveValue('Musterwerk');
	await button('Skip').tap();
	await expect(name).toHaveValue('Third');
	await name.fill('Edited third');
	await prev.tap();
	await expect(page.locator('#review-manufacturer')).toHaveValue('Musterwerk');
	await confirm.tap();
	await expect(name).toHaveValue('Edited third');
	await confirm.tap();
	await expect(page).toHaveURL(/\/summary$/);
	expect((await readDrafts(page))[0]?.confirmedItems).toMatchObject([
		{ name: 'Revised first' },
		{ name: 'Second', manufacturer: 'Musterwerk' },
		{ name: 'Edited third' },
	]);
	expect(
		api.requests.filter((r) => r.method() !== 'GET').map((r) => new URL(r.url()).pathname)
	).toEqual([
		'/api/tools/vision/detect',
		'/api/research/lookups',
		'/api/research/lookups/job/apply',
	]);
});
