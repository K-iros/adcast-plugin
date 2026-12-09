// 生成 environment.windows.json：Windows 降级启动配置（DeepSeek 大脑 + adcast-win 打法）。
// 用法：node scripts/create-windows-env.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, 'environment.json');
const target = path.join(root, 'environment.windows.json');
const env = JSON.parse(fs.readFileSync(source, 'utf8'));

env.name = '案例驱动成片 Agent 环境（Windows 降级启动，DeepSeek）';
env.defaultBrain = 'deepseek';
env.brains = env.brains || {};
env.brains.deepseek = {
  adapter: 'brains/deepseek.mjs',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKeyFile: '~/.deepseek_key',
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  temperature: 0.2,
  maxTokens: 4096,
  maxSteps: 80,
  effort: 'high',
  timeoutMinutes: 480,
  supportsImages: false,
  note: 'Windows 降级启动：DeepSeek OpenAI 兼容 + MCP 工具；不依赖 Codex/agy/3050，不读图。',
};
env.chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
env.playbooks = env.playbooks || {};
env.playbooks['adcast-win'] = {
  name: 'Windows 降级：口播角色资产',
  skill: 'skills/adcast-win',
  roles: ['roles/base-win.md', 'roles/director-win.md'],
  schema: 'runtime/adcast-win-schema.mjs',
  alwaysTools: ['workspace', 'adcast'],
  steps: {
    0: {name: '口播角色资产', tools: ['adcast']},
  },
  narrow: {},
  skipDeliveryGate: true,
  reviewer: null,
  originalityLead: '只做口播角色资产烟测；不生成成片。',
  generationRules: [],
  imageRules: [],
};
env.windows = {
  mode: 'degraded',
  note: 'Windows 降级启动：没有 case-driven-studio/3050、full-cases、Codex/agy；只启动导演 + adcast 工具。完整成片需要 3050 和案例数据。',
  generatedAt: new Date().toISOString(),
};

fs.writeFileSync(target, JSON.stringify(env, null, 1) + '\n');
console.log(`wrote ${target}`);
