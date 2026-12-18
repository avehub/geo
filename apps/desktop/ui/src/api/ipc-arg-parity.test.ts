/**
 * 命令面**入参键名**的跨语言对照门禁（`IPC_COMMANDS` 全量，静态可解析的调用点逐个比）。
 *
 * # 为什么必须有这一份
 * 2026-12-18 现场故障：采集页「任务队列 → 看证据」在桌面端弹
 * `invalid args \`record_id\` for command \`collection_record_get\`: … missing required key record_id`。
 * 根因是 `api/collection.ts` 的 wrapper 发 `{ id }`，而 Rust 形参叫 `record_id`；demo handler
 * 当年也写成读 `args.id` ⇒ **demo 全绿、桌面端必炸**，而存量测试几乎都在 demo 分支上。
 * `contracts/ipc-command-surface.json` 与 `client.command-surface.test.ts` 只钉**命令名集合**，
 * 键名漂移它们看不见——本文件补的就是这一格。
 *
 * # 真值源与判据
 * - Rust 侧：`apps/desktop/src-tauri/src/ipc/*.rs` 的 `#[tauri::command]` 形参名。
 *   `rename_all = "snake_case"` ⇒ 形参名与前端要发的键名逐字相同；`State` / `Window` /
 *   `AppHandle` 这类由 Tauri 注入的形参前端不传，解析时剔除；`Option<T>` 记成可缺省。
 * - 前端侧：`apps/desktop/ui/src/api/*.ts`（非测试文件）里 `call<T>('cmd', { … })` 的**顶层键名**。
 * - 判据两条：① 前端发的每个键都必须是 Rust 形参名（发错名字 = 参数静默丢失）；
 *   ② Rust 的必填形参前端必须都发（少发 = 桌面端 `missing required key`）。
 *
 * # 非空洞 / 不假绿
 * - 首条用例钉住「解析面」本身：Rust 侧解析出的命令数 == `IPC_COMMANDS`，且每条已注册命令
 *   都能在 `api/*.ts` 里找到 wrapper。解析器失效（正则漂了、目录搬家）⇒ 这条先红，
 *   而不是让后面两条在空集合上安静通过。
 * - 带 `...spread` 或传变量的调用点标成 dynamic：②（必填齐全）无法静态判定 ⇒ 跳过，
 *   但 ①（键名合法）仍然照判。
 */
import { describe, expect, it } from 'vitest';

import surfaceJson from '../../../../../contracts/ipc-command-surface.json';
import { listRepoDir, readRepoFile } from '../test/repo-file';
import { IPC_COMMANDS } from './client';

interface CommandSurface {
  note: string;
  rust_registered: string[];
  pending: Array<{ command: string; ledger: string }>;
}

const surface = surfaceJson as CommandSurface;

const RUST_IPC_DIR = ['apps', 'desktop', 'src-tauri', 'src', 'ipc'];
const FRONT_API_DIR = ['apps', 'desktop', 'ui', 'src', 'api'];

/** Tauri 自己注入、前端不传的形参名。 */
const INJECTED_PARAMS = new Set(['state', 'window', 'app', 'app_handle', 'webview_window']);
/** Tauri 自己注入、前端不传的形参类型前缀。 */
const INJECTED_TYPES = /^(?:State|Window|AppHandle|WebviewWindow|Manager)\s*</;

interface RustParam {
  name: string;
  optional: boolean;
}

interface FrontCall {
  cmd: string;
  file: string;
  keys: string[];
  /** `...spread` 或整个 args 传的是变量 ⇒ 必填齐全性无法静态判定。 */
  dynamic: boolean;
}

/** 按顶层分隔符切分（跳过 `()[]{}` 与 `<>` 里面的分隔符）。 */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth -= 1;
    if (ch === separator && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts;
}

/** 取 `openIndex` 处那个开括号配对的内容（不含括号本身）。 */
function balancedBody(src: string, openIndex: number, open: string, close: string): string | null {
  if (src[openIndex] !== open) return null;
  let depth = 0;
  for (let i = openIndex; i < src.length; i += 1) {
    if (src[i] === open) depth += 1;
    else if (src[i] === close) {
      depth -= 1;
      if (depth === 0) return src.slice(openIndex + 1, i);
    }
  }
  return null;
}

function parseRustParam(raw: string): RustParam | null {
  const text = raw.replace(/\/\/[^\n]*/g, '').trim();
  if (text === '') return null;
  const match = /^(?:mut\s+)?(\w+)\s*:\s*([\s\S]+)$/.exec(text);
  if (match === null) return null;
  const [, name, type] = match;
  const declared = type.trim();
  if (INJECTED_PARAMS.has(name) || INJECTED_TYPES.test(declared)) return null;
  return { name, optional: declared.startsWith('Option<') };
}

/** Rust 侧真值源：命令名 → 形参表。 */
function parseRustCommands(): Map<string, RustParam[]> {
  const commands = new Map<string, RustParam[]>();
  const files = listRepoDir(...RUST_IPC_DIR)
    .filter((name) => name.endsWith('.rs') && name !== 'mod.rs')
    .sort();
  for (const file of files) {
    const src = readRepoFile(...RUST_IPC_DIR, file);
    const pattern = /#\[tauri::command[^\]]*\]\s*pub\s+(?:async\s+)?fn\s+(\w+)\s*\(/g;
    for (const match of src.matchAll(pattern)) {
      const params = balancedBody(src, match.index + match[0].length - 1, '(', ')');
      if (params === null) throw new Error(`unbalanced params: ${match[1]} in ${file}`);
      commands.set(
        match[1],
        splitTopLevel(params, ',')
          .map(parseRustParam)
          .filter((param): param is RustParam => param !== null),
      );
    }
  }
  return commands;
}

/** 前端侧：`api/*.ts` 里每个 `call` 调用点发出的顶层键名。 */
function parseFrontCalls(): FrontCall[] {
  const calls: FrontCall[] = [];
  const files = listRepoDir(...FRONT_API_DIR)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort();
  for (const file of files) {
    const src = readRepoFile(...FRONT_API_DIR, file);
    const pattern = /call(?:Via)?<[^;]*?\(\s*'([a-z0-9_]+)'\s*(\)|,)/gs;
    for (const match of src.matchAll(pattern)) {
      const cmd = match[1];
      if (match[2] === ')') {
        calls.push({ cmd, file, keys: [], dynamic: false });
        continue;
      }
      const argsStart = src.indexOf('{', match.index + match[0].length - 1);
      const body = argsStart < 0 ? null : balancedBody(src, argsStart, '{', '}');
      if (body === null) {
        // `call('cmd', args)` 这类把整个对象当变量传的写法：键名无从静态判定。
        calls.push({ cmd, file, keys: [], dynamic: true });
        continue;
      }
      const keys: string[] = [];
      let dynamic = false;
      for (const part of splitTopLevel(body.replace(/\/\/[^\n]*/g, ''), ',')) {
        const entry = part.trim();
        if (entry === '') continue;
        if (entry.startsWith('...')) {
          dynamic = true;
          continue;
        }
        const named = /^(\w+)\s*:/.exec(entry);
        if (named !== null) {
          keys.push(named[1]);
          continue;
        }
        if (/^\w+$/.test(entry)) {
          keys.push(entry); // 简写 `{ projectId }`
          continue;
        }
        dynamic = true;
      }
      calls.push({ cmd, file, keys, dynamic });
    }
  }
  return calls;
}

const rust = parseRustCommands();
const frontCalls = parseFrontCalls();

describe('命令面入参键名 · 前端 wrapper ↔ Rust #[tauri::command] 形参', () => {
  it('解析面覆盖：Rust 侧逐条解析到形参表，前端侧每条已注册命令都有 wrapper', () => {
    expect(rust.size, 'Rust 侧解析出的命令数与 IPC_COMMANDS 不一致').toBe(IPC_COMMANDS.length);
    for (const cmd of IPC_COMMANDS) {
      expect(rust.has(cmd), `${cmd} 在 src-tauri/src/ipc/*.rs 里没解析到 #[tauri::command]`).toBe(true);
    }

    const wrapped = new Set(frontCalls.map((call) => call.cmd));
    const unwrapped = surface.rust_registered.filter((cmd) => !wrapped.has(cmd));
    expect(unwrapped, '这些命令在 api/*.ts 里找不到 wrapper（解析器漂了或调用点搬走了）').toEqual([]);
  });

  it('前端发出的每个键都是 Rust 形参名（发错键名 = 桌面端参数静默丢失）', () => {
    const offenders: string[] = [];
    for (const call of frontCalls) {
      const params = rust.get(call.cmd);
      if (params === undefined) continue; // 上一条用例已经钉住这种情况
      const known = new Set(params.map((param) => param.name));
      for (const key of call.keys) {
        if (!known.has(key)) offenders.push(`${call.cmd}: ${key} (${call.file})`);
      }
    }
    expect(offenders, '键名与 Rust 形参不一致').toEqual([]);
  });

  it('Rust 的必填形参前端都发了（少发 = 桌面端 missing required key）', () => {
    const offenders: string[] = [];
    for (const call of frontCalls) {
      if (call.dynamic) continue;
      const params = rust.get(call.cmd);
      if (params === undefined) continue;
      const sent = new Set(call.keys);
      for (const param of params) {
        if (param.optional || sent.has(param.name)) continue;
        offenders.push(`${call.cmd}: 缺 ${param.name} (${call.file})`);
      }
    }
    expect(offenders, '必填形参没发全').toEqual([]);
  });
});
