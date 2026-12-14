import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const [data, out] = process.argv.slice(2);
const content = JSON.parse(fs.readFileSync(data));
for (const key of ['repair', 'generate', 'raw']) {
  if (!Array.isArray(content[key]) || !content[key].length)
    throw Error('Missing ' + key);
}
const html = fs.readFileSync(
  fileURLToPath(new URL('./report.html', import.meta.url)),
  'utf8',
);
fs.writeFileSync(
  out,
  html.replace('DATA_HERE', () =>
    JSON.stringify(content).replaceAll('<', '\\u003c'),
  ),
);
