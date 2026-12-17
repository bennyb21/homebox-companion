import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test';
import { json, verifiedAttachment } from './fixtures/api';
import { createdItem } from './fixtures/data';
import { selectLocation, analyzePhotos, submitItems } from './helpers/scan';
import { readDrafts } from './helpers/recovery';

const photo = (name: string) => ({
	name,
	mimeType: 'image/png',
	buffer: Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
		'base64'
	),
});
async function pick(page: Page, name: string, ...files: ReturnType<typeof photo>[]) {
	const [picker] = await Promise.all([
		page.waitForEvent('filechooser'),
		page.getByRole('button', { name, exact: true }).click(),
	]);
	const capture = await picker.element().getAttribute('capture');
	expect(capture).toBe(name.startsWith('Upload') ? null : 'environment');
	await picker.setFiles(files);
}

test('serial capture resumes intact and saves both photo pairs on their respective items', async ({
	page,
	api,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const names: string[] = [];
	const attachments: string[] = [];
	api.on('POST', '/api/items', (request) => {
		const name = request.postDataJSON().items[0].name;
		names.push(name);
		return json(createdItem(name));
	});
	api.on('POST', /^\/api\/items\/[^/]+\/attachments$/, async (request) => {
		const form = await new Response(new Uint8Array(request.postDataBuffer()!), {
			headers: { 'content-type': request.headers()['content-type'] },
		}).formData();
		attachments.push(
			`${new URL(request.url()).pathname.split('/')[3]}:${form.get('original_filename') ?? (form.get('file') as File).name}`
		);
		return verifiedAttachment(request);
	});
	await selectLocation(page);
	await pick(page, 'Camera', photo('a.png'));
	await pick(page, 'Photo for item 1', photo('a-detail.png'));
	await pick(page, 'Next item', photo('b.png'));
	await expect(page.getByText('2 items · 3 photos')).toBeVisible();
	await expect
		.poll(async () => (await readDrafts(page, 'deployment:user:g1'))[0]?.images)
		.toMatchObject([
			{ filename: 'a.png', additionalFilenames: ['a-detail.png'] },
			{ filename: 'b.png' },
		]);
	await page.reload();
	await page.getByRole('button', { name: 'Resume Session' }).click();
	await expect(page.getByRole('switch', { name: 'One item per photo' })).not.toBeChecked();
	await pick(page, 'Upload to item 2', photo('b-detail.png'));
	await expect(page.getByText('2 items · 4 photos')).toBeVisible();
	await page.getByRole('button', { name: 'Fill in manually' }).click();
	for (const name of ['First', 'Second']) {
		await expect(page.locator('#review-name')).toHaveValue('');
		await page.locator('#review-name').fill(name);
		await page.getByRole('button', { name: 'Confirm', exact: true }).click();
	}
	await expect(page).toHaveURL(/\/summary$/);
	expect(api.requests.filter((r) => r.method() !== 'GET')).toHaveLength(0);
	await submitItems(page);
	await expect(page).toHaveURL(/\/success$/);
	expect(names).toEqual(['First', 'Second']);
	expect(attachments.sort()).toEqual(
		['First:a.png', 'First:a-detail.png', 'Second:b.png', 'Second:b-detail.png'].sort()
	);
});

test('a new upload starts with its first valid photo, cancel creates no group, analysis is per item', async ({
	page,
	api,
}) => {
	let calls = 0;
	api.on('POST', '/api/tools/vision/detect', () =>
		json({ items: [{ name: `Detected ${++calls}`, quantity: 1 }] })
	);
	await selectLocation(page);
	await pick(page, 'Upload', photo('a.png'));
	await pick(page, 'Next item');
	await pick(page, 'Photo for item 1', photo('back.png'));
	await expect(page.getByText('1 item · 2 photos')).toBeVisible();
	await pick(
		page,
		'Upload as new item',
		{ ...photo('invalid.png'), buffer: Buffer.from('invalid') },
		photo('b.png'),
		photo('label.png')
	);
	await expect(page.getByText('2 items · 4 photos')).toBeVisible();
	await expect
		.poll(async () => (await readDrafts(page, 'deployment:user:g1'))[0]?.images)
		.toMatchObject([
			{ filename: 'a.png', additionalFilenames: ['back.png'] },
			{ filename: 'b.png', additionalFilenames: ['label.png'] },
		]);
	await analyzePhotos(page);
	expect(calls).toBe(2);
});
