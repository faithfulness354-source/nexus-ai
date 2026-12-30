import assert from 'node:assert/strict';
import sharp from 'sharp';
import { cleanCoverUrl, coverCandidates, coverInitials, coverSource } from './grid-cover';
import { inspectCover, planCover, renderGridCover } from './grid-cover-render';

for (const bad of [null, undefined, '', '   ', 'null', 'undefined', 'ccdefault:', 'none', 'C:\\pics\\a.png', '//evil.test/a.png', 'javascript:alert(1)', 'blob:https://x.test/1', 'data:text/html;base64,AAAA', 42]) {
  assert.equal(cleanCoverUrl(bad), '', String(bad));
}
assert.equal(cleanCoverUrl(' /uploads/a.png '), '/uploads/a.png');
assert.equal(coverSource({ avatar: 'null', banner: 'https://x.test/b.png' }), 'https://x.test/b.png');
assert.deepEqual(coverCandidates({ gridCover: '/g.webp', avatar: '/a.png', banner: '/a.png' }), [
  { src: '/g.webp', normalized: true }, { src: '/a.png', normalized: false },
]);
assert.deepEqual(coverCandidates({ avatar: '/a.png', banner: '/b.png', brokenCovers: ['/a.png'] }), [{ src: '/b.png', normalized: false }]);
assert.deepEqual(coverCandidates({ avatar: '', banner: '' }), []);
assert.equal(coverInitials('Luna Starweaver'), 'LS');
assert.equal(coverInitials('THE EXILED HERO OF KORDA'), 'EH');
assert.equal(coverInitials(''), '?');

assert.equal(planCover(800, 1200), 'native');
assert.equal(planCover(832, 1216), 'crop');
assert.equal(planCover(1024, 1024), 'pad');
assert.equal(planCover(2056, 765), 'pad');

const sample = (w: number, h: number) => sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#2a6f97"/><circle cx="${w * 0.7}" cy="${h * 0.3}" r="${Math.min(w, h) / 5}" fill="#ef476f"/></svg>`,
)).png().toBuffer();

(async () => {
  for (const [w, h, mode] of [[832, 1216, 'crop'], [600, 1000, 'crop'], [1024, 1024, 'pad'], [2056, 765, 'pad'], [400, 1400, 'pad']] as const) {
    const buf = await sample(w, h);
    const info = await inspectCover(buf);
    assert.ok(info.ok && info.plan === mode, `${w}x${h}`);
    const out = await renderGridCover(buf, w, h);
    const meta = await sharp(out.bytes).metadata();
    assert.deepEqual([out.mode, meta.width, meta.height, meta.format], [mode, 600, 900, 'webp']);
  }
  // EXIF rotation decides the real shape.
  const rotated = await sharp(await sample(1200, 800)).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const info = await inspectCover(rotated);
  assert.ok(info.ok && info.plan === 'native');

  assert.equal((await inspectCover(Buffer.from('<html>not found</html>'))).ok, false);
  assert.equal((await inspectCover(await sharp({ create: { width: 400, height: 600, channels: 3, background: '#000' } }).png().toBuffer())).ok, false);
  const whole = await sharp(await sample(800, 800)).jpeg().toBuffer();
  assert.equal((await inspectCover(whole.subarray(0, Math.floor(whole.length / 2)))).ok, false);
  console.log('grid-cover tests passed');
})().catch((err) => { console.error(err); process.exit(1); });
