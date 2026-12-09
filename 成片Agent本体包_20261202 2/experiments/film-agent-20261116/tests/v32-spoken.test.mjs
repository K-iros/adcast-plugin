// 单测（v3.2 数字念法通用化，tools/lib/spoken.mjs）：单位、符号、时间、量词前的“两”按通用规则念，教育片原有念法不变；
// 型号、版本号这类少见写法代码不猜，写手在脚本里给念法对照（script.json 的 readings）时照用、盖过默认念法。不配音、不调模型。
// 11/26：单个字母的单位（g、L、l、m、h）只有产品资料里写过的才转（测试里直接传进去）；冒号只在时间语境念“点”；负号念“负”、温度念“零下”。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 本片状态放临时目录（念法对照从 state/script.json 读），import 之前设好
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-v32-spoken-')), st = path.join(dir, 'state');
fs.mkdirSync(st, {recursive:true});
process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir;
const {spokenForm, spokenWith, numberSpoken, displayPairsFor, matchShotTexts, scriptReadings} = await import('../tools/lib/spoken.mjs');
const saveScript = value => fs.writeFileSync(path.join(st, 'script.json'), JSON.stringify(value));
const each = (pairs, fn = spokenForm) => { for (const [written, spoken] of pairs) assert.equal(fn(written), spoken, written); };
const withUnits = (...u) => t => spokenWith(t, [], new Set(u)); // 假定产品资料里写过这几个单字母单位
test.after(() => fs.rmSync(dir, {recursive:true, force:true}));

test('教育：年份逐位、整数按万千百、序数“第二”、量词前“两”，原有念法不变', () => {
  each([
    ['2024年带出32位清北生，14000名学生平均提分20分。', '二零二四年带出三十二位清北生，一万四千名学生平均提分二十分。'],
    ['第2章讲108招数学模型', '第二章讲一百零八招数学模型'],
    ['702分，120-140分，涨了20%，提了3.5分', '七百零二分，一百二十到一百四十分，涨了百分之二十，提了三点五分'],
    ['130+的学生，20000+人，2个方法，第2步，2000元，10年，生于1999。', '一百三十多的学生，两万多人，两个方法，第二步，两千元，十年，生于一九九九。'],
    ['2位老师带2年', '两位老师带两年'],
    ['2024-2025年', '二零二四到二零二五年'],
  ]);
  // numberSpoken 单用也是同一套
  assert.equal(numberSpoken('2024年带出32位清北生'), '二零二四年带出三十二位清北生');
});

test('教育：序数和算式里的 2 不被“两”误伤，算式字母不当单位', () => {
  each([
    ['2年级', '二年级'], ['2月14日', '二月十四日'], ['2024年2月', '二零二四年二月'], ['x的2次方', '艾克斯的二次方'],
    ['考了2分', '考了二分'], ['2号', '二号'],
    ['1+1=2', '一加一=二'], ['2m+1', '二艾姆加一'], ['若2m-1=3', '若二艾姆-一=三'],
    ['x大于0时', '艾克斯大于零时'],
  ]);
});

test('美妆：克、摄氏度、SPF 加号、两支、百分数', () => {
  each([
    ['40g', '四十克'], ['38.4g', '三十八点四克'], ['每支40g，2支装', '每支四十克，两支装'],
    ['2.7°C', '二点七摄氏度'], ['2.7℃', '二点七摄氏度'], ['-5℃也不结块', '零下五摄氏度也不结块'],
    ['SPF50+', 'SPF五十加'], ['PA+++', 'PA加加加'], ['SPF50+ PA++++', 'SPF五十加 PA加加加加'],
    ['2支', '两支'], ['2片面膜', '两片面膜'], ['2管', '两管'],
    ['96%', '百分之九十六'], ['提亮30%-50%', '提亮百分之三十到百分之五十'], ['10-20%', '百分之十到百分之二十'],
    ['360°无死角', '三百六十度无死角'],
  ], withUnits('g'));
});

test('日化：毫升、升、公斤、几瓶、百分数', () => {
  each([
    ['500ml', '五百毫升'], ['30mL', '三十毫升'], ['100ML', '一百毫升'], ['1L', '一升'], ['1.5L装', '一点五升装'], ['2L', '两升'],
    ['3瓶', '三瓶'], ['2瓶', '两瓶'], ['2袋', '两袋'],
    ['99.9%', '百分之九十九点九'], ['2kg', '两公斤'], ['5mg', '五毫克'],
    ['30ml-50ml', '三十到五十毫升'], ['3-5ml', '三到五毫升'],
  ], withUnits('L'));
});

test('App：小时、天、分钟；5G、iOS 18 这类型号代码不乱改', () => {
  each([
    ['2小时', '两小时'], ['2分钟', '两分钟'], ['3天', '三天'], ['2-3天', '两到三天'], ['24h', '二十四艾尺'], ['8min', '八分钟'],
    ['5000mAh', '五千毫安时'], ['120Hz', '一百二十赫兹'],
  ]);
  assert.equal(withUnits('h')('24h'), '二十四小时', '产品资料里写过 h 才念小时');
  // 大写 G 不当“克”；连在一起的字母（iOS、App）照原样留给配音念
  assert.doesNotMatch(spokenForm('5G网络'), /克/u);
  assert.match(spokenForm('5G网络'), /^五.*网络$/u);
  assert.equal(spokenForm('iOS18'), 'iOS十八');
  assert.equal(spokenForm('升级到iOS 18'), '升级到iOS 十八');
  assert.equal(spokenForm('App里2小时'), 'App里两小时');
  // 数字前连着字母的（型号、pH 值、维生素）不换单位
  assert.equal(spokenForm('pH5.5'), 'pH五点五');
  assert.doesNotMatch(spokenForm('X5L'), /升/u);
});

test('门店：几号店、几楼、营业时间、几家', () => {
  each([
    ['3号店', '三号店'], ['1楼', '一楼'], ['2楼', '二楼'], ['2家', '两家'],
    ['每天8:30', '每天八点三十'], ['9:00开门', '九点开门'], ['早上8:05', '早上八点零五'], ['下午2:30', '下午两点三十'], ['营业10:00-22:00', '营业十点到二十二点'],
    ['200㎡门店', '二百平方米门店'], ['步行5km', '步行五公里'], ['10cm', '十厘米'], ['3mm', '三毫米'],
  ]);
  // 比例不是时间：原样不动
  assert.equal(spokenForm('16:9'), '16:9');
});

test('字幕照原样显示：念法转了的句子成对给', () => {
  assert.deepEqual(displayPairsFor(['每支40ml。没有数字。']), [{spoken:'每支四十毫升。', display:'每支40ml。'}]);
  assert.deepEqual(displayPairsFor(['SPF50+的防晒。']), [{spoken:'SPF五十加的防晒。', display:'SPF50+的防晒。'}]);
});

test('写手给的念法对照（script.json 的 readings）：照用、盖过默认念法，字幕照原样，脚本改了就重读', () => {
  // 没给对照：代码按默认保守地转
  assert.deepEqual(scriptReadings(), []);
  assert.equal(spokenForm('含B5和pH5.5配方'), '含比五和pH五点五配方');
  saveScript({version:1, paragraphs:['含B5和pH5.5配方。', '升级到iOS 18。'],
    readings:[{display:'B5', spoken:'B五'}, {display:'pH5.5', spoken:'P H 五点五'}, {display:'iOS 18', spoken:'爱欧艾斯十八'}, {display:'5', spoken:'不收'}]});
  // 写法至少两个字（单个“5”不收，免得把所有 5 都换掉）；念法去空白；稿子里有空没空都认
  assert.deepEqual(scriptReadings().map(r => r.display).sort(), ['B5', 'iOS18', 'pH5.5']);
  assert.equal(spokenForm('含B5和pH5.5配方。'), '含B五和PH五点五配方。');
  assert.equal(spokenForm('升级到iOS 18。'), '升级到爱欧艾斯十八。');
  assert.equal(spokenForm('升级到iOS18。'), '升级到爱欧艾斯十八。');
  // 对照以外的照默认规则
  assert.equal(spokenForm('含B5，每支40ml。'), '含B五，每支四十毫升。');
  // 字幕：念写手给的念法，显示稿子原文
  assert.deepEqual(displayPairsFor(['含B5和pH5.5配方。', '升级到iOS18。']), [{spoken:'含B五和PH五点五配方。', display:'含B5和pH5.5配方。'}, {spoken:'升级到爱欧艾斯十八。', display:'升级到iOS18。'}]);
  // 切镜照原稿写也能对上配音念法
  const shots = [{paragraph:1, text:'含B5和'}, {paragraph:1, text:'pH5.5配方。'}];
  assert.deepEqual(matchShotTexts(shots, ['含B五和PH五点五配方。']), []);
  assert.deepEqual(shots.map(s => s.text), ['含B五和', 'PH五点五配方。']);
  // 写手改了对照（脚本重存）：马上按新的念
  saveScript({version:2, paragraphs:['含B5和pH5.5配方。'], readings:[{display:'B5', spoken:'维生素B五'}]});
  assert.equal(spokenForm('含B5和pH5.5配方。'), '含维生素B五和pH五点五配方。');
  // 去掉对照：回到默认念法
  saveScript({version:3, paragraphs:['含B5和pH5.5配方。']});
  assert.equal(spokenForm('含B5和pH5.5配方。'), '含比五和pH五点五配方。');
  // 不读脚本、直接给对照也行（试算用）
  assert.equal(spokenWith('续航5G版', [{display:'5G', spoken:'五G'}]), '续航五G版');
});

test('11/26 收紧：单字母单位默认照字母念（物理量），产品资料里写过才转；冒号只在时间语境念点；负号念负、温度念零下', () => {
  each([
    ['质量为2m的物体', '质量为二艾姆的物体'], ['高度为2h', '高度为二艾尺'], ['一支40g', '一支四十吉'], ['一瓶2L', '一瓶二艾勒'],
    ['比例尺1:20', '比例尺1:20'], ['按1:3兑水', '按1:3兑水'], ['a:b=2:3', '诶:比=2:3'], ['8:30', '8:30'],
    ['周六晚上8:00开讲', '周六晚上八点开讲'], ['每天7:30开门', '每天七点三十开门'],
    ['-45°', '负四十五度'], ['-2的平方', '负二的平方'], ['x-1=3', '艾克斯-一=三'], ['120-140分', '一百二十到一百四十分'],
    ['气温-5℃', '气温零下五摄氏度'], ['温度降到-3度', '温度降到零下三度'], ['-5℃也不结块', '零下五摄氏度也不结块'],
    ['长5cm宽3cm', '长五厘米宽三厘米'], ['每节课45min', '每节课四十五分钟'],
  ]);
  assert.equal(withUnits('g')('一支40g'), '一支四十克'); assert.equal(withUnits('L')('一瓶2L'), '一瓶两升'); assert.equal(withUnits('m')('跑100m'), '跑一百米');
  assert.equal(withUnits('m')('若2m-1=3'), '若二艾姆-一=三', '写过 m 也不把算式里挨着运算符的 m 当单位');
});
