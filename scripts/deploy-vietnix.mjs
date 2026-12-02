import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_FILE = resolve(ROOT_DIR, 'logs/deploy-hook.log');
const SSH_HOST = process.env.DEPLOY_SSH_HOST || 'vietnix-roundcubemail-reskin';
const REMOTE_DIR = process.env.DEPLOY_REMOTE_DIR || '~/roundcube.vitrasau.info.vn';
const TARGET_BRANCH = process.env.DEPLOY_BRANCH || 'master';
const ZERO_SHA = '0000000000000000000000000000000000000000';
const REMOTE_CMD = `cd ${REMOTE_DIR} && git fetch origin ${TARGET_BRANCH} && git reset --hard origin/${TARGET_BRANCH}`;

function logLine(msg) {
    mkdirSync(dirname(LOG_FILE), { recursive: true });
    appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
}

function runSsh({ inherit = false } = {}) {
    return spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'StrictHostKeyChecking=accept-new', SSH_HOST, REMOTE_CMD], {
        cwd: ROOT_DIR,
        stdio: inherit ? 'inherit' : 'pipe',
        encoding: 'utf8',
        windowsHide: !inherit,
    });
}

function readMasterSha() {
    try {
        for (const line of readFileSync(0, 'utf8').split(/\r?\n/)) {
            const [localRef, localSha, remoteRef] = line.trim().split(/\s+/);
            if (remoteRef === `refs/heads/${TARGET_BRANCH}` && localRef !== '(delete)' && localSha && localSha !== ZERO_SHA) {
                return localSha;
            }
        }
    } catch {}
    return null;
}

function remoteSha(remote) {
    const r = spawnSync('git', ['ls-remote', remote, `refs/heads/${TARGET_BRANCH}`], {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        windowsHide: true,
    });
    return r.status === 0 ? (r.stdout.trim().split(/\s+/)[0] || null) : null;
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const [mode = '--now', a1, a2] = process.argv.slice(2);

if (mode === '--now') {
    process.exit(runSsh({ inherit: true }).status ?? 1);
}

if (mode === '--from-pre-push') {
    if (process.env.SKIP_VIETNIX_DEPLOY === '1') {
        process.exit(0);
    }
    const sha = readMasterSha();
    if (!sha) {
        process.exit(0);
    }
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--watch-and-deploy', sha, a1 || 'origin'], {
        cwd: ROOT_DIR,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
    });
    child.unref();
    console.error(`[vietnix-deploy] Push ${TARGET_BRANCH} xong se tu dong SSH keo code len ${SSH_HOST}. Log: logs/deploy-hook.log`);
    process.exit(0);
}

if (mode === '--watch-and-deploy') {
    await sleep(500);
    let synced = false;
    for (let i = 1; i <= 60; i++) {
        if (remoteSha(a2 || 'origin') === a1) {
            synced = true;
            break;
        }
        await sleep(1000);
    }
    if (!synced) {
        logLine(`ABORT remote did not match ${a1}`);
        process.exit(1);
    }
    const res = runSsh();
    if (res.stdout?.trim()) {
        logLine(`OUT:\n${res.stdout.trim()}`);
    }
    if (res.stderr?.trim()) {
        logLine(`ERR:\n${res.stderr.trim()}`);
    }
    logLine(res.status === 0 ? `SUCCESS ${a1}` : `FAIL exit=${res.status}`);
    process.exit(res.status ?? 1);
}
