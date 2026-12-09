// 2026-11-26：agy 自己退回的调用（参数校验没过，没送到我们工具）把 agy 的原话交回给模型；以前只写“agy 没给原因”。
// 五条测试片 22 次这种失败，18 次是漏了 agy 要求的 toolSummary，4 次是漏了我们参数里的必填项（no、text、kind）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {translate, agyRefusalText} from '../brains/antigravity.mjs';

const state = () => ({thought:'', message:'', lastMessage:'', seq:0, calls:{}, started:new Set(), finished:new Set(), servers:['workspace'], take:() => null});
const refused = text => ({sessionUpdate:'tool_call_update', toolCallId:'c1', name:'mcp_workspace_save_storyboard', status:'failed', content:[{type:'content', content:{type:'text', text}}]});

test('漏了 toolSummary：交回 agy 原话，说明没存、补上原样重调', () => {
  const st = state();
  translate({sessionUpdate:'tool_call', toolCallId:'c1', name:'mcp_workspace_save_storyboard', rawInput:{shots:[{id:'shot_001'}]}, status:'pending'}, st);
  const done = translate(refused("invalid arguments:\n- missing property 'toolSummary'"), st).find(e => e.type === 'item.completed');
  assert.equal(done.item.status, 'failed');
  const text = done.item.result.content[0].text;
  assert.match(text, /missing property 'toolSummary'/u);
  assert.match(text, /没有送到工具，什么都没存/u);
  assert.match(text, /补上它，其余参数原样重调/u);
  assert.doesNotMatch(text, /没给原因/u);
});

test('漏了我们参数里的必填项：照 agy 原话交回，让它补齐', () => {
  const text = agyRefusalText(refused("invalid arguments:\n- at '/paragraphs/0': missing property 'no'"));
  assert.match(text, /missing property 'no'/u);
  assert.match(text, /按上面说的补齐或改对参数/u);
});

test('不是参数校验的失败（没给原因、服务断了）：不说没花钱，提示先查有没有存上、交出去，再决定重调', () => {
  for (const update of [{sessionUpdate:'tool_call_update', status:'failed'}, refused('MCP error -32000: Connection closed'), refused('transport error: broken pipe')]) {
    const text = agyRefusalText(update);
    assert.match(text, /^工具调用没成功/u);
    assert.doesNotMatch(text, /没花钱|没有送到工具/u, '不能断定没送到');
    assert.match(text, /先查一下.*交出去没有/u);
    assert.match(text, /别直接重调重复花钱/u);
  }
  assert.match(agyRefusalText(refused('MCP error -32000: Connection closed')), /Connection closed/u, '原话照转');
  assert.match(agyRefusalText({sessionUpdate:'tool_call_update', status:'failed'}), /agy 没给原因/u);
});

test('会话说明的“工具怎么调”提醒每次都带 toolSummary', () => {
  const src = fs.readFileSync(new URL('../brains/antigravity.mjs', import.meta.url), 'utf8');
  assert.match(src, /# 工具怎么调[^`]*每次调工具都要带 toolSummary/u);
});
