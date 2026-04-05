#!/usr/bin/env node
/**
 * Sync local ~/.osborn/config/agents/ → Supabase agent_files table
 * Run: node scripts/sync-agents-up.mjs
 */
import { createClient } from '@supabase/supabase-js';
import fs from 'fs/promises';
import path from 'path';
import { existsSync } from 'fs';
import 'dotenv/config';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_ANON_KEY');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const AGENTS_DIR = path.join(process.env.HOME, '.osborn', 'config', 'agents');
const TRANSLATIONS_DIR = path.join(process.env.HOME, '.osborn', 'data', 'translations');

function parseFrontmatter(content) {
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

async function main() {
  const entries = await fs.readdir(AGENTS_DIR, { withFileTypes: true });
  const agents = entries.filter(e => e.isDirectory());

  let totalFiles = 0;

  for (const agent of agents) {
    const agentDir = path.join(AGENTS_DIR, agent.name);
    const files = (await fs.readdir(agentDir)).filter(f => f.endsWith('.md'));

    // Read agents.md for metadata (fallback to identity.md)
    let meta = {};
    const agentsMd = path.join(agentDir, 'agents.md');
    const identityMd = path.join(agentDir, 'identity.md');
    const metaFile = existsSync(agentsMd) ? agentsMd : identityMd;
    if (existsSync(metaFile)) {
      meta = parseFrontmatter(await fs.readFile(metaFile, 'utf-8'));
    }

    for (const file of files) {
      if (file.startsWith('.')) continue;
      const content = await fs.readFile(path.join(agentDir, file), 'utf-8');

      // Check for cached CN translation
      const cnPath = path.join(TRANSLATIONS_DIR, agent.name, `${file}.cn.md`);
      const cnCache = existsSync(cnPath) ? await fs.readFile(cnPath, 'utf-8') : null;

      const row = {
        agent_id: agent.name,
        filename: file,
        content,
        cn_cache: cnCache,
        role: meta.role || (agent.name === 'osborn' ? 'core' : 'sub'),
        agent_name: meta.name || agent.name,
        agent_icon: meta.icon || '🤖',
        agent_color: meta.color || '#6366f1',
        agent_desc: meta.description || '',
        agent_model: meta.model || 'claude-sonnet-4-20250514',
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase
        .from('agent_files')
        .upsert(row, { onConflict: 'agent_id,filename' });

      if (error) {
        console.error(`  ERROR ${agent.name}/${file}: ${error.message}`);
      } else {
        totalFiles++;
      }
    }
    console.log(`  ${agent.name}: ${files.length} files`);
  }

  console.log(`\nDone. ${totalFiles} files synced to Supabase.`);
}

main().catch(console.error);
