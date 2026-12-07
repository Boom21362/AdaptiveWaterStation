// Run from the repo root: node firmware/StationCloud/test/run.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envelope } from '../../../Backend/mqtt-bridge/forward.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const build = mkdtempSync(join(tmpdir(), 'stationcloud-'));
const exe = join(build, process.platform === 'win32' ? 'core_test.exe' : 'core_test');
try {
  execFileSync('g++', ['-std=c++17', '-Wall', '-Wextra', '-Werror', '-O1', join(here, 'core_test.cpp'), '-o', exe], {stdio: 'inherit'});
  const out = execFileSync(exe, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']});
  const lines = out.trim().split(/\r?\n/);
  for (const line of lines) {
    const {raw_payload: sample} = envelope(Buffer.from(line));
    console.log('ok', sample.node_id, 'seq', sample.seq, sample.event?.type ?? 'sample');
  }
  console.log('All', lines.length, 'firmware samples accepted by the MQTT bridge envelope.');
} finally {
  try {
    unlinkSync(exe);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  rmdirSync(build);
}
