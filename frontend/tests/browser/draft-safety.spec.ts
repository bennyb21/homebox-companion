import { test, expect } from './fixtures/test';
import { json } from './fixtures/api';
import { location } from './fixtures/data';
import { selectLocation, analyzePhotos } from './helpers/scan';
import { readDrafts } from './helpers/recovery';
import { uploadSyntheticPhoto } from '../fullstack/synthetic-photo';

const proposal = {
	name: 'Manufacturer',
	target: 'manufacturer',
	current: '',
	value: 'Suggestion',
	evidence: '',
	source_urls: [],
};
const result = { status: 'matched', sources: [], ambiguity: '' };

test('recovery protects photos and edits before any location change', async ({ page, api }) => {
	api.on('GET', '/api/locations/tree', () => json([location(), location('loc-2', 'Workshop')]));
	api.on('GET', '/api/locations/loc-2', () => json(location('loc-2', 'Workshop')));
	api.on('POST', '/api/tools/vision/detect', () =>
		json({ items: [{ name: 'Original', quantity: 1 }] })
	);
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await uploadSyntheticPhoto(page);
	await analyzePhotos(page);
	await page.locator('#review-name').fill('Edited in storage');
	await expect
		.poll(async () => (await readDrafts(page))[0]?.activeReviewDraft)
		.toMatchObject({ name: 'Edited in storage' });
	const [before] = await readDrafts(page);
	await page.reload();
	const resume = page.getByRole('button', { name: 'Resume Session' });
	await expect(resume).toBeVisible();
	await expect(
		page.getByRole('button', { name: /Storage|Workshop|Continue to Capture/ })
	).toHaveCount(0);
	page.once('dialog', (dialog) => dialog.dismiss());
	await page.getByRole('button', { name: 'Discard draft' }).click();
	await expect(resume).toBeVisible();
	await expect(page.getByText('2 photos', { exact: true })).toBeVisible();
	await page.reload();
	await expect(resume).toBeVisible();
	expect((await readDrafts(page))[0]).toMatchObject({
		id: before.id,
		locationName: 'Storage',
		activeReviewDraft: { name: 'Edited in storage' },
		images: [{ additionalDataUrls: [expect.stringMatching(/^data:image/)] }],
	});
	await resume.click();
	await expect(page.locator('#review-name')).toHaveValue('Edited in storage');
	await expect(page.getByRole('button', { name: 'Confirm', exact: true })).toBeEnabled();
	expect(api.requests.filter((r) => r.method() === 'POST')).toHaveLength(1);
});

test('an already open second tab cannot overwrite another draft on autosave', async ({
	page,
	api,
	context,
}) => {
	const second = await context.newPage();
	await second.goto('/location');
	await second.getByRole('button', { name: /Storage/ }).waitFor();
	api.on('POST', '/api/tools/vision/detect', () =>
		json({ items: [{ name: 'Original', quantity: 1 }] })
	);
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await analyzePhotos(page);
	await page.locator('#review-name').fill('Main tab');
	await expect
		.poll(async () => (await readDrafts(page))[0]?.activeReviewDraft)
		.toMatchObject({ name: 'Main tab' });
	const [draft] = await readDrafts(page);
	await second.getByRole('button', { name: /Storage/ }).click();
	await second.getByRole('button', { name: 'Select current location' }).click();
	await second.getByRole('button', { name: 'Continue to Capture' }).click();
	await uploadSyntheticPhoto(second);
	await analyzePhotos(second);
	await expect(second.getByText('Unable to save. Keep this page open and retry.')).toBeVisible();
	expect((await readDrafts(page))[0]).toMatchObject({
		id: draft.id,
		activeReviewDraft: { name: 'Main tab' },
	});
	await second.getByRole('button', { name: 'Discard entire draft' }).click();
	await second.getByRole('button', { name: 'Discard draft', exact: true }).click();
	await expect(second.getByRole('button', { name: 'Resume Session' })).toBeVisible();
	expect((await readDrafts(page))[0]?.id).toBe(draft.id);
	await second.close();
});

test('mobile research: keep edits on recovery and adopt before advancing', async ({
	page,
	api,
}) => {
	await page.setViewportSize({ width: 412, height: 850 });
	api.on('POST', '/api/tools/vision/detect', () =>
		json({
			items: [
				{
					name: 'Spacer',
					quantity: 1,
					entity_type_id: '00000000-0000-4000-8000-000000000010',
					template_id: '00000000-0000-4000-8000-000000000020',
					custom_fields: { Code: '007' },
				},
			],
		})
	);
	api.on('GET', '/api/research/capabilities', () => json({ enabled: true }));
	let lookups = 0;
	let revision = '';
	api.on('POST', '/api/research/lookups', (req) => {
		lookups++;
		revision = req.postDataJSON().revision;
		return json({ id: 'first', result, proposals: [proposal] });
	});
	const applied: unknown[] = [];
	api.on('POST', '/api/research/lookups/first/apply', (req) => {
		const body = req.postDataJSON();
		applied.push(body);
		return json({ patch: {}, item_patch: { manufacturer: body.edits[0] } });
	});
	await selectLocation(page);
	await uploadSyntheticPhoto(page);
	await analyzePhotos(page);
	const confirm = page.getByRole('button', { name: 'Confirm', exact: true });
	const research = page.getByRole('button', { name: 'Research this item', exact: true });
	await research.click();
	const select = page.getByLabel('Adopt Manufacturer', { exact: true });
	await expect(select).toBeVisible();
	await expect(confirm).toHaveCount(0);
	await expect(research).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'AI Correction', exact: true })).toHaveCount(0);
	const field = page.locator('#product-research').getByLabel('Manufacturer', { exact: true });
	await field.fill('Edited maker');
	await select.check();
	const adopt = page.getByRole('button', { name: 'Adopt 1 field', exact: true });
	await expect(adopt).toBeInViewport();
	await expect
		.poll(async () => (await readDrafts(page))[0]?.pendingResearch)
		.toMatchObject({ selected: [0], review: { proposals: [{ value: 'Edited maker' }] } });
	await page.reload();
	await page.getByRole('button', { name: 'Resume Session' }).click();
	await expect(field).toHaveValue('Edited maker');
	await expect(select).toBeChecked();
	expect(lookups).toBe(1);
	expect(applied).toEqual([]);
	await adopt.click();
	await expect(confirm).toBeEnabled();
	await expect(page.locator('#review-manufacturer')).toHaveValue('Edited maker');
	expect(applied).toEqual([
		expect.objectContaining({ selected: [0], revision, edits: { '0': 'Edited maker' } }),
	]);
	await confirm.click();
	await expect(page).toHaveURL(/\/summary$/);
	await expect.poll(async () => (await readDrafts(page))[0]?.pendingResearch).toBeUndefined();
	expect(
		api.requests.filter((r) => r.method() === 'POST' && r.url().includes('/api/items'))
	).toHaveLength(0);
});

test('editing job A survives refresh and applying B, not a replaced result', async ({
	page,
	api,
}) => {
	let applied = false;
	let changed = false;
	let refreshes = 0;
	api.on('GET', '/api/items', () =>
		json([
			{ id: 'a', name: 'A' },
			{ id: 'b', name: 'B' },
		])
	);
	api.on('GET', '/api/research/jobs', () => {
		refreshes++;
		return json(
			['a', 'b'].map((item) => ({
				item,
				id: 'job-' + item,
				state: item === 'b' && applied ? 'applied' : 'matched',
				result: {
					research: result,
					proposals: [{ ...proposal, value: changed ? 'New result' : item }],
				},
			}))
		);
	});
	api.on('POST', '/api/research/jobs/job-b/apply', () => {
		applied = true;
		return json({ state: 'applied' });
	});
	await page.goto('/research');
	const a = page.locator('section').first();
	const b = page.locator('section').nth(1);
	const field = a.getByLabel('Manufacturer', { exact: true });
	const select = a.getByLabel('Adopt Manufacturer', { exact: true });
	await field.fill('Manual edit');
	await select.check();
	const refresh = page.getByRole('button', { name: 'Refresh jobs' });
	await refresh.click();
	await expect.poll(() => refreshes).toBe(2);
	await expect(refresh).toBeEnabled();
	await expect(field).toHaveValue('Manual edit');
	await expect(select).toBeChecked();
	await b.getByLabel('Adopt Manufacturer', { exact: true }).check();
	await b.getByRole('button', { name: 'Apply selected to Homebox' }).click();
	await expect(b.getByLabel('Adopt Manufacturer', { exact: true })).toHaveCount(0);
	await expect(field).toHaveValue('Manual edit');
	await expect(select).toBeChecked();
	expect(
		api.requests.filter((r) => r.method() === 'POST').map((r) => new URL(r.url()).pathname)
	).toEqual(['/api/research/jobs/job-b/apply']);
	changed = true;
	await refresh.click();
	await expect(field).toHaveValue('New result');
	await expect(select).not.toBeChecked();
});
