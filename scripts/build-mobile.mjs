import {cp, mkdir} from 'node:fs/promises';
import {join} from 'node:path';

const output = 'dist-mobile';
await mkdir(output, {recursive: true});
for (const file of ['index.html', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'sponsor.json', 'data']) {
  await cp(file, join(output, file), {recursive: true});
}
