// 自测（不花钱）：拿 11/16 正式成片已经配好的整条配音，走和 voice 工具同一个对齐函数，写进自测运行目录的本片状态，后面的切镜、包装、合成就能接着测。
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const run = path.resolve(process.argv[2]);
const studio = path.resolve('../case-driven-studio');
const project = path.join(studio, 'multi-shot-projects/video-xes-0to1-spine');
const input = JSON.parse(fs.readFileSync(path.join(project, '00-input.json'), 'utf8'));
const wav = path.join(run, 'state/audio/full-voiceover.wav');
fs.mkdirSync(path.dirname(wav), {recursive:true});
fs.copyFileSync(path.join(project, 'assets/audio/full-voiceover.wav'), wav);
const {alignTtsWavAcoustically} = await import(pathToFileURL(path.join(studio, 'pipeline-studio/lib/acoustic-tts-alignment.mjs')).href);
const started = Date.now();
const alignment = await alignTtsWavAcoustically({wavPath:wav, asrText:input.asrText, shotId:'film', fps:30, voice:'longshuo_v2'});
fs.writeFileSync(path.join(run, 'state/alignment-global.json'), JSON.stringify(alignment));
const paragraphs = input.asrText.split('\n');
fs.writeFileSync(path.join(run, 'state/voice.json'), JSON.stringify({file:wav, asrText:input.asrText, paragraphs, provider:'selftest(复用 11/16 正式成片配音)', voice:'longshuo_v2', durationSeconds:alignment.audioDurationSeconds}, null, 1));
console.log(`对齐完成 ${((Date.now() - started) / 1000).toFixed(0)} 秒，${alignment.characters.length} 字，${alignment.timingProvenance}`);
