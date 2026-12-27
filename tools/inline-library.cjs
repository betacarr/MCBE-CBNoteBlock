// 沿用上游 index.html 压缩过的 HTML/CSS，只同步开发页末尾的脚本。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { minify } = require('terser');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
async function build() {
    const dev = read('dev.html');
    const release = read('index.html');
    const scripts = dev.match(/<script src="\.\/src\/library-client\.js"><\/script>\s*<script>([\s\S]*?)<\/script>\s*<\/html>\s*$/);
    const target = /(<\/body>\s*<script>)[\s\S]*?(<\/script>\s*<\/html>\s*)$/;
    if (!scripts || !target.test(release)) throw new Error('页面脚本结构已变化，请检查内联位置');
    const { code } = await minify({
        'library-client.js': read('src/library-client.js'),
        'dev.html': scripts[1]
    }, { toplevel: true, compress: { passes: 2 } });
    if (!code || /<\/script/i.test(code)) throw new Error('无法安全内联脚本');
    const output = release.replace(target, (_, before, after) => before + code + after);
    if (output === release) return;
    if (process.argv.includes('--check')) throw new Error('index.html 尚未同步，请执行 node tools/inline-library.cjs');
    fs.writeFileSync(path.join(root, 'index.html'), output);
}
build().catch(error => { console.error(error); process.exitCode = 1; });
