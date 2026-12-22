import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const release = JSON.parse(await readFile('dist/data/release.json', 'utf8'));
const pages = {
  home: ['index.html'],
  directory: ['directory/index.html', 'directory/help/health/index.html', 'directory/page/2/index.html'],
  editorial: ['impact.html', 'our-story.html', 'editorial-policy.html', 'privacy.html',
    '404.html', 'service/breakthrough-daytime-support/index.html'],
  details: ['service/bowery-mission/index.html', 'sources/index.html'],
  tools: ['join.html', 'account.html', 'corrections.html'],
};

for (const [family, paths] of Object.entries(pages)) {
  test(`${family} pages use the shared shell and only their own versioned presentation`, async () => {
    for (const path of paths) {
      const html = await readFile('dist/' + path, 'utf8');
      const links = [...html.matchAll(/<link rel="stylesheet" href="(\/finish-([a-z]+)(?:\.[a-f0-9]{12})?\.css)\?v=([a-f0-9]{12})"/g)];
      assert.deepEqual(links.map(match => match[2]), ['core', family], path);
      for (const [, url, name, version] of links) {
        const bytes = await readFile('dist' + url);
        assert.equal(createHash('sha256').update(bytes).digest('hex').slice(0, 12), version, url);
        if (name === 'core' || name === 'directory') {
          assert.equal(release.offlineAssets[`/finish-${name}.css`], url);
        }
      }
      const fonts = [...html.matchAll(/<link rel="preload" as="font" href="([^"]+)"/g)];
      assert.equal(fonts.length, 1, path);
      assert.ok(fonts[0][1].startsWith('/fonts/'));
      assert.equal((await readFile('dist' + fonts[0][1])).toString('ascii', 0, 4), 'wOF2');
    }
  });
}
