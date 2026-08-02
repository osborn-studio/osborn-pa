#!/usr/bin/env node
/**
 * Sync local ~/.osborn/config/agents/ → Supabase agent_files table
 * Run: node scripts/sync-agents-up.mjs
 */
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';

export function parseFrontmatter(content) {
  const meta = {};
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return meta;
  for (const line of match[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) {
      meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    }
  }
  return meta;
}

export async function syncAgentsUp({
  supabase,
  agentsDir = path.join(homedir(), '.osborn', 'config', 'agents'),
  translationsDir = path.join(homedir(), '.osborn', 'data', 'translations'),
  fsImpl = fs,
  exists = existsSync,
  log = console,
} = {}) {
  if (!supabase) throw new Error('A service-role Supabase client is required');

  const entries = await fsImpl.readdir(agentsDir, { withFileTypes: true });
  const agents = entries.filter(e => e.isDirectory());

  let totalFiles = 0;
  let attemptedFiles = 0;
  const failures = [];

  for (const agent of agents) {
    const agentDir = path.join(agentsDir, agent.name);
    const files = (await fsImpl.readdir(agentDir)).filter(f => f.endsWith('.md'));

    // Read agents.md for metadata (fallback to identity.md)
    let meta = {};
    const agentsMd = path.join(agentDir, 'agents.md');
    const identityMd = path.join(agentDir, 'identity.md');
    const metaFile = exists(agentsMd) ? agentsMd : identityMd;
    if (exists(metaFile)) {
      meta = parseFrontmatter(await fsImpl.readFile(metaFile, 'utf-8'));
    }

    for (const file of files) {
      if (file.startsWith('.')) continue;
      const content = await fsImpl.readFile(path.join(agentDir, file), 'utf-8');

      // Check for cached CN translation
      const cnPath = path.join(translationsDir, agent.name, `${file}.cn.md`);
      const cnCache = exists(cnPath) ? await fsImpl.readFile(cnPath, 'utf-8') : null;

      const row = {
        agent_id: agent.name,
        filename: file,
        content,
        cn_cache: cnCache,
        role: meta.role || (agent.name === 'osborn' ? 'core' : 'sub'),
        agent_name: meta.name || agent.name,
        agent_icon: meta.icon || '\u{1F916}',
        agent_color: meta.color || '#6366f1',
        agent_desc: meta.description || '',
        agent_model: meta.model || 'claude-sonnet-4-20250514',
        updated_at: new Date().toISOString(),
      };

      attemptedFiles++;
      const { error } = await supabase
        .from('agent_files')
        .upsert(row, { onConflict: 'agent_id,filename' });

      if (error) {
        failures.push({ agent: agent.name, file, message: error.message || String(error) });
        log.error(`  ERROR ${agent.name}/${file}: ${error.message || String(error)}`);
      } else {
        totalFiles++;
      }
    }
    log.log(`  ${agent.name}: ${files.length} files`);
  }

  if (failures.length > 0) {
    throw new Error(`Agent sync failed: ${failures.length}/${attemptedFiles} writes failed`);
  }

  log.log(`\nDone. ${totalFiles} files synced to Supabase.`);
  return { attemptedFiles, totalFiles };
}

function loadLocalEnv() {
  const envPath = fileURLToPath(new URL('../.env.local', import.meta.url));
  if (existsSync(envPath)) loadEnvFile(envPath);
}

export async function main({
  getServiceSupabaseImpl = getServiceSupabase,
  loadEnvImpl = loadLocalEnv,
  ...options
} = {}) {
  loadEnvImpl();
  return syncAgentsUp({ ...options, supabase: getServiceSupabaseImpl() });
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  });
}
