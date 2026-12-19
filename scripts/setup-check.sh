#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
file="${1:-.env}"
if [[ ! -f "$file" ]]; then echo "Missing bridge configuration. Start with .env.example" >&2; exit 1; fi
node --env-file="$file" --input-type=module - "$file" <<'JS'
import {statSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {openSource,snapshot} from './bridge/source.js'
import {api} from './bridge/main.js'
const cfg=process.env
if(statSync(process.argv[2]).mode & 0o077)throw Error('Set config permissions to 600')
if(!cfg.PROJECTS?.trim())throw Error('Specify PROJECTS')
if(spawnSync(cfg.T3_BIN||'t3',['thread','send','--help'],{stdio:'ignore'}).status!==0)throw Error('T3 CLI not found or incompatible')
if(spawnSync(cfg.T3_BIN||"t3",["auth","session","issue","--help"],{stdio:"ignore"}).status!==0)throw Error("T3 CLI lacks scoped sessions for Settle")
const db=openSource(cfg)
const events=snapshot(db,cfg,new Date(Date.now()-300000).toISOString())
db.close()
console.log('Read-only T3 check passed. Recent cards:',events.length)
const call=api(cfg)
const res=await fetch(new URL('/health',cfg.WORKER_URL),{redirect:'error'})
if(!res.ok||!(await res.json()).ok)throw Error('Health check failed')
if(!Array.isArray((await call('actions')).actions))throw Error('Queue check failed')
console.log('Worker and authenticated queue OK. Delivery:',cfg.DRY_RUN==='false'?'live':'dry run')
JS
