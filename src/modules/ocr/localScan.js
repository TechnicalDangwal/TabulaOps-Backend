import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const resolve = path => fileURLToPath(new URL('../../../'+path, import.meta.url));
const render = resolve('node_modules/.bin/tabula-render');
const reader = resolve('scripts/policy_ml.py');
const unavailable = 'Local OCR unavailable or unreadable page. Check the scanner and retry with a clear PDF.';

function run(command,args,bytes,maxBuffer) {
  return new Promise((resolve,reject) => {
    const child = execFile(command,args,{
      timeout:15000, maxBuffer, killSignal:'SIGKILL', encoding:'buffer',
      env:{PATH:process.env.PATH, OPENBLAS_NUM_THREADS:'1'},
    },(error,output) => {
      if (error || !output.length) reject(new Error(unavailable));
      else resolve(output);
    });
    child.stdin.on('error',() => reject(new Error(unavailable)));
    child.stdin.end(bytes);
  });
}

export async function scanPage(buffer,index) {
  if (!existsSync(render)) {
    const text = await run(resolve('node_modules/.bin/tabula-scan'),[String(index)],buffer,512*1024);
    if (!text.toString().trim()) throw new Error(unavailable);
    return {rawText:text.toString().trim(),method:'local_vision'};
  }
  const pixels = await run(render,[String(index)],buffer,8_000_000);
  const output = await run('python3',['-B',reader,'read'],pixels,512*1024);
  const evidence = JSON.parse(output.toString());
  if (evidence.version !== 'print-v1' || !evidence.lines?.length) throw new Error(unavailable);
  const values = new Map();
  for (const {label,value} of evidence.lines) {
    if (values.has(label) && values.get(label) !== value) throw new Error('Local OCR found conflicting values.');
    values.set(label,value);
  }
  return {
    method:'local_ml', evidence,
    rawText:evidence.lines.map(({label,value}) => label+': '+value).join('\n'),
  };
}
