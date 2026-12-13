import {cp, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const android = 'android/app';
const resources = join(android, 'src/main/res');
const {version} = JSON.parse(await readFile('package.json', 'utf8'));
const gradle = join(android, 'build.gradle');
const build = await readFile(gradle, 'utf8');
await writeFile(gradle, build.replace(/versionName "[^"]+"/, `versionName "${version}"`));

const folders = await readdir(resources);
for (const folder of folders.filter(name => /^mipmap-.*dpi$/.test(name))) {
  for (const icon of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
    await cp('icon-512.png', join(resources, folder, icon));
  }
}

const styles = join(resources, 'values/styles.xml');
const xml = await readFile(styles, 'utf8');
await writeFile(styles, xml.replace(
  '<item name="android:background">@drawable/splash</item>',
  '<item name="windowSplashScreenBackground">#101010</item>\n' +
  '        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher</item>\n' +
  '        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>'
));

const manifest = join(android, 'src/main/AndroidManifest.xml');
const manifestXml = await readFile(manifest, 'utf8');
if (!manifestXml.includes('android.permission.CAMERA')) {
  await writeFile(manifest, manifestXml.replace('</manifest>',
    '    <uses-permission android:name="android.permission.CAMERA" />\\n' +
    '    <uses-feature android:name="android.hardware.camera" android:required="false" />\\n' +
    '</manifest>'));
}
