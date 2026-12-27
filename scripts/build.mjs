// The editable HTML and its local script tags are the complete build manifest.
import {readFile,writeFile,access} from 'node:fs/promises';
import {resolve,dirname,relative} from 'node:path';
import {minify} from 'terser';
const checking=process.argv.includes('--check');
const classicOnly=process.argv.includes('--classic');
const sourceCache=new Map();
async function inline(code){
    if(!sourceCache.has(code)){
        const {code:js}=await minify(code,{ecma:2020,toplevel:false,format:{comments:false,inline_script:true}});
        if(!js||/<\/script/i.test(js))throw Error('Invalid inline script');
        sourceCache.set(code,'<script>'+js+'</script>');
    }
    return sourceCache.get(code);
}
async function build(folder){
    const dev=resolve(folder,'dev.html'),release=resolve(folder,'index.html');
    const html=await readFile(dev,'utf8');
    const scripts=/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g;
    const parts=[];
    let position=0;
    for(const match of html.matchAll(scripts)){
        parts.push(html.slice(position,match.index));
        let code=match[2];
        if(match[1]){
            const path=resolve(dirname(dev),match[1]);
            if(relative(process.cwd(),path).startsWith('..')||!path.endsWith('.js')||code.trim()){
                throw Error('Invalid script source '+match[1]);
            }
            code=await readFile(path,'utf8');
        }
        parts.push(await inline(code));
        position=match.index+match[0].length;
    }
    const out=parts.join('')+html.slice(position);
    if(!position||/<script\b[^>]+\bsrc\s*=/i.test(out))throw Error('Expected self-contained scripts');
    if(checking){
        if(out!==await readFile(release,'utf8'))throw Error(relative(process.cwd(),release)+' is out of date');
    }else await writeFile(release,out);
}
if(!classicOnly)await build('.');
if(await access('classic/dev.html').then(()=>true,()=>false))await build('classic');
else if(classicOnly)throw Error('Missing classic source');
