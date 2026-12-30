import assert from 'node:assert/strict';
import { centerRegion, imagesInText, isCropOf, looksLegacyCropped, parseStoredImageName, pickCandidate, sameStem, untransformedUrl, visibleShare } from './cover-restore';

const id = '1a7a9ef3-7f27-4776-bda3-68cb3a9f7a37';
assert.deepEqual(parseStoredImageName(`https://x.test/cards/u/${id}-79624-765x765.png`), { stem: '79624', width: 765, height: 765 });
assert.deepEqual(parseStoredImageName(`/uploads/1791516802543-${id}-1024x1024.png`), { stem: id, width: 1024, height: 1024 });
assert.deepEqual(parseStoredImageName('/uploads/1791564941377-Sienna_00010_.png'), { stem: 'Sienna_00010_', width: null, height: null });

assert.ok(looksLegacyCropped('/uploads/1791389230731-korda-400x250.webp'));
assert.ok(looksLegacyCropped('/a-800x1200.png'));
assert.ok(!looksLegacyCropped('/a-1200x675.webp'));
assert.ok(!looksLegacyCropped('/nexus_assets/images/sfw/001-jessica-hale.png'));

assert.deepEqual(centerRegion(1024, 1536, 1024, 1024), { left: 0, top: 256, width: 1024, height: 1024 });
assert.equal(visibleShare(2000, 1000, 500, 500), 0.5);

const px = Array.from({ length: 256 }, (_, i) => (i * 37) % 256);
assert.ok(isCropOf(px, px.map((v) => v + 1), false));
assert.ok(!isCropOf(px, px.map((v) => 255 - v), true));
assert.ok(!isCropOf(new Array(256).fill(90), new Array(256).fill(90), true));

const base = { width: 800, height: 1200, share: 0.667, diff: 1, onCard: true };
assert.equal(pickCandidate([{ ...base, url: 'g' }, { ...base, url: 'o', width: 1024, height: 1536 }])?.url, 'o');
assert.equal(pickCandidate([{ ...base, url: 'g' }, { ...base, url: 'w', share: 0.37 }])?.url, 'w');
assert.equal(pickCandidate([]), null);

assert.deepEqual(imagesInText('<img alt="" src="/a.png"> ![x](https://x.test/b.png)'), ['/a.png', 'https://x.test/b.png']);
assert.deepEqual(imagesInText('intro\nhttps://x.test/c.webp\nsee https://x.test/d.png'), ['https://x.test/c.webp']);

assert.ok(sameStem('SELINA_BANNER', 'SELINA BANNER'));
assert.ok(!sameStem('selina', 'selina 2'));
assert.ok(!sameStem('_', '-'));

assert.equal(untransformedUrl('https://x.test/storage/v1/render/image/public/b/a.png?width=200&resize=cover'), 'https://x.test/storage/v1/object/public/b/a.png');
assert.equal(untransformedUrl('/_next/image?url=%2Fuploads%2Fa.png&w=640&q=75'), '/uploads/a.png');
assert.equal(untransformedUrl('/uploads/a.png?w=100&v=2'), '/uploads/a.png?v=2');
assert.equal(untransformedUrl('/uploads/a.png?v=2'), null);
assert.equal(untransformedUrl('https://x.test/storage/v1/object/public/b/a.png'), null);
console.log('cover-restore tests passed');
