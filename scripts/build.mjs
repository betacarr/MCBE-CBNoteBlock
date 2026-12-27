// 保留开发页的 HTML、样式、内嵌资源和顶层函数名，只内联并压缩应用脚本。
import { readFile, writeFile } from 'node:fs/promises';
import { minify } from 'terser';

const source = await readFile('dev.html','utf8');
const external = '<script src="core.js"></script>';
const main = /<script>([\s\S]*?)<\/script>/g;
const scripts = [...source.matchAll(main)];
if (!source.includes(external) || scripts.length !== 1) {
    throw Error('请检查 dev.html 的核心脚本和页面脚本入口');
}

async function inline(code) {
    const result = await minify(code, { ecma:2020, toplevel:false, format:{ comments:false, inline_script:true } });
    return '<script>' + result.code + '</script>';
}

const core = await inline(await readFile('core.js','utf8'));
const ui = await inline(scripts[0][1]);
const output = source.replace(main, () => ui).replace(external, () => core);
if (/<script\b[^>]+\bsrc\s*=/i.test(output)) throw Error('发布页仍有外部脚本');
if (process.argv.includes('--check')) {
    if (output !== await readFile('index.html','utf8')) throw Error('index.html 已过期，请先运行 npm run build');
} else {
    await writeFile('index.html', output);
}
