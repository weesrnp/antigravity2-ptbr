const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const child_process = require('child_process');

const { readAsarLayout, patchAsarArchive, validateAsarCandidate } = require('./src/asar_patcher');
const {
    patchPreloadJs,
    patchUtilsJs,
    patchMenuJs,
    patchTrayJs,
    patchLoadingOverlayJs,
    patchUpdaterJs,
    patchMainProcessModule,
    MAIN_PROCESS_PATCH_TARGETS
} = require('./src/main_patches');

// Compara nomes de diretórios de versão do Node como v8.17.0 / v24.22.2 em ordem numérica crescente (ordem lexicográfica colocaria v8 depois de v24)
function compareNodeVersions(a, b) {
    const parse = v => String(v).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

// Seleciona um interpretador Node >= 14 com suporte a sintaxe moderna (encadeamento opcional ?., etc.) para verificação --check.
// Os arquivos dist do Antigravity usam encadeamento opcional; validar com Node antigo (ex.: v8) acusaria falso erro de sintaxe.
function resolveCheckNode() {
    const majorOf = out => {
        const m = String(out).trim().match(/v?(\d+)\./);
        return m ? parseInt(m[1], 10) : 0;
    };
    if (majorOf(process.versions.node) >= 14) return process.execPath;
    const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
    const seen = new Set();
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (!dir || seen.has(dir)) continue;
        seen.add(dir);
        const candidate = path.join(dir, exeName);
        if (!fs.existsSync(candidate)) continue;
        try {
            const ver = child_process.execFileSync(candidate, ['-v'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            if (majorOf(ver) >= 14) return candidate;
        } catch (e) {}
    }
    return null;
}

function resolveSudoUserInfo() {
    const sudoUser = process.env.SUDO_USER;
    if (!sudoUser || sudoUser === 'root') return null;
    let home = null;
    let uid = /^\d+$/.test(String(process.env.SUDO_UID || '')) ? Number(process.env.SUDO_UID) : null;
    let gid = /^\d+$/.test(String(process.env.SUDO_GID || '')) ? Number(process.env.SUDO_GID) : null;

    if (process.platform === 'linux') {
        try {
            const passwd = fs.readFileSync('/etc/passwd', 'utf8');
            for (const line of passwd.split(/\r?\n/)) {
                if (!line || line.startsWith('#')) continue;
                const fields = line.split(':');
                if (fields[0] === sudoUser && fields.length >= 6) {
                    if (fields[5] && fs.existsSync(fields[5])) home = fields[5];
                    if (uid === null && /^\d+$/.test(fields[2])) uid = Number(fields[2]);
                    if (gid === null && /^\d+$/.test(fields[3])) gid = Number(fields[3]);
                    break;
                }
            }
        } catch (e) {}
        if (!home) {
            const fallbackHome = path.join('/home', sudoUser);
            if (fs.existsSync(fallbackHome)) home = fallbackHome;
        }
    } else if (process.platform === 'darwin') {
        const macHome = path.join('/Users', sudoUser);
        if (fs.existsSync(macHome)) home = macHome;
    }
    return { user: sudoUser, home, uid, gid };
}

function resolveRealHome() {
    const sudoInfo = resolveSudoUserInfo();
    if (sudoInfo && sudoInfo.home) return sudoInfo.home;
    return os.homedir();
}

function resolveLinuxConfigBaseDir() {
    const sudoInfo = resolveSudoUserInfo();
    const xdg = process.env.XDG_CONFIG_HOME;
    if (xdg && (!sudoInfo || !xdg.startsWith('/root/'))) {
        return xdg;
    }
    return path.join(resolveRealHome(), '.config');
}

// Completa o PATH no macOS / Linux para localizar ferramentas do sistema e gerenciadores de versão do Node
if (process.platform === 'darwin' || process.platform === 'linux') {
    const realHome = resolveRealHome();
    const extraPaths = process.platform === 'darwin'
        ? [
            '/usr/local/bin',
            '/opt/homebrew/bin',
            '/opt/homebrew/sbin',
            '/opt/local/bin',
            path.join(realHome, '.volta', 'bin'),
            path.join(realHome, '.asdf', 'shims'),
            path.join(realHome, '.local', 'share', 'mise', 'shims'),
            path.join(realHome, '.local', 'bin'),
            path.join(realHome, '.fnm', 'current', 'bin'),
            path.join(realHome, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
            path.join(realHome, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin')
        ]
        : [
            '/usr/local/bin',
            '/usr/bin',
            '/bin',
            path.join(realHome, '.volta', 'bin'),
            path.join(realHome, '.asdf', 'shims'),
            path.join(realHome, '.local', 'share', 'mise', 'shims'),
            path.join(realHome, '.local', 'bin'),
            path.join(realHome, '.fnm', 'current', 'bin'),
            path.join(realHome, '.local', 'share', 'fnm', 'aliases', 'default', 'bin')
        ];
    const nvmVersionsDir = path.join(realHome, '.nvm', 'versions', 'node');
    if (fs.existsSync(nvmVersionsDir)) {
        try {
            // Ordena por versão em ordem crescente (não lexicográfica) para que a versão mais recente seja inserida por último com unshift e fique na frente do PATH.
            // Ordem lexicográfica colocaria v8.x depois de v24.x, priorizando uma versão antiga do Node.
            const versions = fs.readdirSync(nvmVersionsDir).sort(compareNodeVersions);
            for (const v of versions) {
                extraPaths.push(path.join(nvmVersionsDir, v, 'bin'));
            }
        } catch (e) {}
    }
    const currentPaths = (process.env.PATH || '').split(':').filter(Boolean);
    for (const p of extraPaths) {
        if (!currentPaths.includes(p) && fs.existsSync(p)) {
            currentPaths.unshift(p);
        }
    }
    const nodeBinDir = path.dirname(process.execPath);
    if (!currentPaths.includes(nodeBinDir)) {
        currentPaths.unshift(nodeBinDir);
    }
    process.env.PATH = currentPaths.join(':');
}

const BRAND_TITLE_ALIASES = {
    english: 'english',
    en: 'english',
    default: 'english',
    hidden: 'hidden',
    hide: 'hidden',
    none: 'hidden',
    translated: 'translated',
    pt: 'translated',
    'pt-br': 'translated',
    ptbr: 'translated'
};

function getOptionValue(name, defaultValue) {
    const args = process.argv.slice(2);
    let result = defaultValue;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === name) {
            if (i + 1 < args.length && args[i + 1] && !args[i + 1].startsWith('--')) {
                result = args[i + 1];
                i++;
            }
        } else if (args[i].startsWith(name + '=')) {
            result = args[i].slice(name.length + 1);
        }
    }
    return result;
}

const rawBrandTitle = String(getOptionValue('--brand-title', 'english')).toLowerCase();
let BRAND_TITLE_MODE = BRAND_TITLE_ALIASES[rawBrandTitle] || 'english';
if (!BRAND_TITLE_ALIASES[rawBrandTitle]) {
    console.warn(`[Aviso] Valor não reconhecido para --brand-title "${rawBrandTitle}"; usando english por padrão.`);
}

const SIGNATURE_START = "/* --- ANTIGRAVITY CHINESE LOCALIZATION START --- */";
const SIGNATURE_END = "/* --- ANTIGRAVITY CHINESE LOCALIZATION END --- */";

function normalizeText(text) {
    if (!text) return "";
    return text.replace(/\s+/g, ' ')
               .trim()
               .replace(/’/g, "'")
               .replace(/‘/g, "'")
               .replace(/“/g, '"')
               .replace(/”/g, '"')
               .replace(/…/g, '...');
}

function loadDictionary({
    brandTitle = BRAND_TITLE_MODE
} = {}) {
    const totalMap = {};
    const dictsDir = path.join(__dirname, 'dicts');
    if (!fs.existsSync(dictsDir)) {
        throw new Error(`Diretório de dicionários não encontrado: ${dictsDir}`);
    }
    const files = fs.readdirSync(dictsDir).filter(file => file.endsWith('.json')).sort();
    for (const file of files) {
        const filePath = path.join(dictsDir, file);
        try {
            const fileContent = fs.readFileSync(filePath, 'utf-8');
            const data = JSON.parse(fileContent);
            for (const [k, v] of Object.entries(data)) {
                const normK = normalizeText(k);
                if (normK) totalMap[normK] = v;
            }
        } catch (e) {
            throw new Error(`Falha ao analisar arquivo de dicionário (${filePath}): ${e.message}`);
        }
    }
    if (Object.keys(totalMap).length === 0) {
        throw new Error(`Nenhuma entrada válida carregada do diretório de dicionários: ${dictsDir}`);
    }
    if (brandTitle === 'english') {
        delete totalMap[normalizeText('Antigravity')];
    } else if (brandTitle === 'hidden') {
        totalMap[normalizeText('Antigravity')] = '';
    }
    return totalMap;
}

function generateJs(options = {}) {
    const brandTitle = options.brandTitle !== undefined ? String(options.brandTitle) : BRAND_TITLE_MODE;
    const fullDict = loadDictionary({
        brandTitle
    });
    const dictJson = JSON.stringify(fullDict);
    const runtimePath = path.join(__dirname, 'src', 'preload_runtime.js');
    const runtimeTemplate = fs.readFileSync(runtimePath, 'utf-8');

    const body = runtimeTemplate
        .replace('DICT_PLACEHOLDER', () => dictJson);

    return `${SIGNATURE_START}\n${body}\n${SIGNATURE_END}`;
}

let wasAppRunning = false;

function resolveLinuxAppRoot(installDir) {
    if (!installDir) return null;
    let resolved = path.resolve(installDir);
    if (path.basename(resolved).toLowerCase() === 'resources' && fs.existsSync(path.join(resolved, 'app.asar'))) {
        resolved = path.dirname(resolved);
    }
    return resolved;
}

function findLinuxExecutable(installDir) {
    const appRoot = resolveLinuxAppRoot(installDir);
    if (!appRoot) return null;
    for (const name of ['antigravity', 'Antigravity', 'antigravity-bin']) {
        const candidate = path.join(appRoot, name);
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                return candidate;
            }
        } catch (e) {}
    }
    return null;
}

function extractLinuxDirsFromWrapper(scriptPath) {
    const dirs = [];
    try {
        const stat = fs.statSync(scriptPath);
        if (!stat.isFile() || stat.size === 0 || stat.size > 32768) return dirs;
        const buf = fs.readFileSync(scriptPath);
        if (!buf.subarray(0, 2).equals(Buffer.from('#!'))) return dirs;
        const text = buf.toString('utf8');
        const pathRegex = /(["'])(\/[^"'\r\n]*antigravity[^"'\r\n]*)\1|(?:^|[\s=])(\/[^\s"'`$;|&<>()]*antigravity[^\s"'`$;|&<>()]*)/gim;
        let m;
        while ((m = pathRegex.exec(text)) !== null) {
            const raw = (m[2] || m[3] || '').replace(/\/+$/, '');
            if (!raw || raw.includes('$')) continue;
            dirs.push(raw);
            const parent = path.dirname(raw);
            if (parent && parent !== '/' && parent !== raw) dirs.push(parent);
        }
    } catch (e) {}
    return dirs;
}

function extractLinuxDirsFromDesktopFile(desktopPath) {
    const dirs = [];
    try {
        if (!fs.existsSync(desktopPath) || !fs.statSync(desktopPath).isFile()) return dirs;
        const text = fs.readFileSync(desktopPath, 'utf8');
        for (const line of text.split(/\r?\n/)) {
            const m = line.match(/^\s*Exec\s*=\s*(.+)$/);
            if (!m) continue;
            const execVal = m[1].trim();
            const firstTokenMatch = execVal.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/);
            const bin = firstTokenMatch ? (firstTokenMatch[1] || firstTokenMatch[2] || firstTokenMatch[3]) : '';
            if (!bin || !path.isAbsolute(bin)) continue;
            try {
                const real = fs.realpathSync(bin);
                dirs.push(path.dirname(real));
                dirs.push(path.dirname(path.dirname(real)));
                for (const d of extractLinuxDirsFromWrapper(real)) dirs.push(d);
            } catch (e) {
                dirs.push(path.dirname(bin));
            }
        }
    } catch (e) {}
    return dirs;
}

function findLinuxLauncher(installDir) {
    const appRoot = resolveLinuxAppRoot(installDir);
    if (!appRoot) return null;
    const realHome = resolveRealHome();
    const binCandidates = [
        '/usr/local/bin/antigravity',
        '/usr/bin/antigravity',
        path.join(realHome, '.local', 'bin', 'antigravity')
    ];
    for (const binPath of binCandidates) {
        try {
            if (!fs.existsSync(binPath) || !fs.statSync(binPath).isFile()) continue;
            const real = fs.realpathSync(binPath);
            if (real === appRoot || real.startsWith(appRoot + path.sep)) {
                return binPath;
            }
            const referencedDirs = extractLinuxDirsFromWrapper(real).map(d => path.resolve(d));
            if (referencedDirs.some(d => d === appRoot || d.startsWith(appRoot + path.sep))) {
                return binPath;
            }
        } catch (e) {}
    }
    return findLinuxExecutable(installDir);
}

function getAncestorPids() {
    const ancestors = new Set([process.pid]);
    if (process.ppid) ancestors.add(process.ppid);
    if (process.platform !== 'linux') return ancestors;
    let current = process.ppid;
    for (let depth = 0; depth < 32 && current > 1; depth++) {
        try {
            const stat = fs.readFileSync(`/proc/${current}/stat`, 'utf8');
            const closeParen = stat.lastIndexOf(')');
            if (closeParen === -1) break;
            const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
            const ppid = Number(fields[1]);
            if (!Number.isInteger(ppid) || ppid <= 1 || ancestors.has(ppid)) break;
            ancestors.add(ppid);
            current = ppid;
        } catch (e) {
            break;
        }
    }
    return ancestors;
}

function findLinuxAppPids(installDir, procDir = '/proc') {
    const pids = [];
    if (!fs.existsSync(procDir)) return pids;
    const ancestors = getAncestorPids();
    const appRoot = resolveLinuxAppRoot(installDir);
    let entries;
    try {
        entries = fs.readdirSync(procDir);
    } catch (e) {
        return pids;
    }
    for (const entry of entries) {
        if (!/^\d+$/.test(entry)) continue;
        const pid = Number(entry);
        if (!Number.isInteger(pid) || pid <= 1 || ancestors.has(pid)) continue;
        let exePath = '';
        try {
            exePath = fs.readlinkSync(path.join(procDir, entry, 'exe')).replace(/ \(deleted\)$/, '');
        } catch (e) {
            continue;
        }
        if (!exePath) continue;
        const base = path.basename(exePath).toLowerCase();
        if (base !== 'antigravity' && base !== 'antigravity-bin') continue;
        if (appRoot) {
            if (exePath === appRoot || exePath.startsWith(appRoot + path.sep)) {
                pids.push(pid);
            }
        } else {
            pids.push(pid);
        }
    }
    return pids;
}

function checkIfAppIsRunning(installDir) {
    try {
        if (process.platform === 'win32') {
            const stdout = child_process.execSync('tasklist /fi "imagename eq Antigravity.exe" /nh', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            return stdout.toLowerCase().includes('antigravity.exe');
        } else if (process.platform === 'darwin') {
            const stdout = child_process.execSync('pgrep -x Antigravity || pgrep -f "/Antigravity\\.app/Contents/MacOS/Antigravity"', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            return stdout.trim().length > 0;
        } else if (process.platform === 'linux') {
            return findLinuxAppPids(installDir).length > 0;
        }
    } catch (e) {
        // ignore
    }
    return false;
}

function sleepSync(ms) {
    try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    } catch (e) {
        const start = Date.now();
        while (Date.now() - start < ms) {}
    }
}

function closeAntigravityProcesses(installDir) {
    console.log("[1] Cliente Antigravity em execução detectado; encerrando para liberar o bloqueio de arquivo...");
    try {
        // Primeira etapa: envia sinal de encerramento suave (WM_CLOSE / SIGTERM) para o processo principal gravar dados antes de sair
        if (process.platform === 'win32') {
            child_process.execSync('taskkill /im Antigravity.exe >nul 2>nul');
        } else if (process.platform === 'linux') {
            for (const pid of findLinuxAppPids(installDir)) {
                try { process.kill(pid, 'SIGTERM'); } catch (e) {}
            }
        } else {
            child_process.execSync('killall -TERM Antigravity >/dev/null 2>&1; pkill -TERM -x Antigravity >/dev/null 2>&1');
        }
    } catch (e) {}

    // Aguarda até 2,5 segundos para o processo principal encerrar
    const waitStart = Date.now();
    while (Date.now() - waitStart < 2500) {
        sleepSync(250);
        if (!checkIfAppIsRunning(installDir)) break;
    }

    // Segunda etapa: garante o encerramento dos subprocessos GPU/Renderer remanescentes para liberar totalmente o bloqueio do app.asar
    try {
        if (process.platform === 'win32') {
            child_process.execSync('taskkill /f /im Antigravity.exe /t >nul 2>nul');
        } else if (process.platform === 'linux') {
            for (const pid of findLinuxAppPids(installDir)) {
                try { process.kill(pid, 'SIGKILL'); } catch (e) {}
            }
        } else {
            child_process.execSync('killall Antigravity >/dev/null 2>&1; killall "Antigravity Helper" >/dev/null 2>&1; pkill -x Antigravity >/dev/null 2>&1; pkill -f "/Antigravity\\.app/Contents/MacOS/Antigravity" >/dev/null 2>&1');
        }
    } catch (e) {}
    sleepSync(1200);
}

function detectInstallationDir(manualDir) {
    if (manualDir) {
        if (fs.existsSync(manualDir)) {
            let resolved = path.resolve(manualDir);
            if (fs.statSync(resolved).isFile() && /app\.asar$/i.test(resolved)) {
                resolved = path.dirname(resolved);
            }
            return resolved;
        } else {
            console.error(`[Erro] O caminho informado manualmente não existe: ${manualDir}`);
            process.exit(1);
        }
    }

    const candidates = [];
    const seenCandidates = new Set();
    const addCandidate = (candidate) => {
        if (!candidate) return;
        const normalized = path.resolve(candidate);
        const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
        if (!seenCandidates.has(key)) {
            candidates.push(normalized);
            seenCandidates.add(key);
        }
    };
    const hasAntigravityResources = (candidate) => {
        return fs.existsSync(path.join(candidate, "resources", "app.asar")) ||
            fs.existsSync(path.join(candidate, "app.asar")) ||
            fs.existsSync(path.join(candidate, "Contents", "Resources", "app.asar"));
    };

    if (process.platform === 'win32') {
        addCandidate(process.env.ANTIGRAVITY_INSTALL_DIR);
        addCandidate(process.env.ANTIGRAVITY_HOME);

        const registryRoots = [
            'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
            'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
            'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
        ];
        for (const root of registryRoots) {
            try {
                const output = child_process.execFileSync('cmd', ['/d', '/u', '/c', `reg query "${root}" /s /f Antigravity /d`], { encoding: 'utf16le', stdio: 'pipe' });
                for (const line of output.split(/\r?\n/)) {
                    const match = line.match(/^\s*(InstallLocation|DisplayIcon)\s+REG_\w+\s+(.+)$/i);
                    if (!match) continue;
                    let value = match[2].trim().replace(/,-?\d+$/, '').trim().replace(/^"|"$/g, '');
                    if (/Antigravity\.exe$/i.test(value)) {
                        value = path.dirname(value);
                    }
                    addCandidate(value);
                }
            } catch (e) {}
        }

        const driveLetters = ['C', 'D', 'E', 'F'];
        for (const drive of driveLetters) {
            addCandidate(`${drive}:\\Programs\\Antigravity`);
            addCandidate(`${drive}:\\Antigravity`);
        }
        addCandidate("C:\\Program Files\\Antigravity");

        const localAppdata = process.env.LOCALAPPDATA;
        if (localAppdata) {
            addCandidate(path.join(localAppdata, 'Programs', 'antigravity'));
        }
    } else if (process.platform === 'darwin') {
        addCandidate(process.env.ANTIGRAVITY_INSTALL_DIR);
        addCandidate(process.env.ANTIGRAVITY_HOME);
        addCandidate("/Applications/Antigravity.app");
        if (process.env.HOME) {
            addCandidate(path.join(process.env.HOME, 'Applications', 'Antigravity.app'));
        }
        if (process.env.SUDO_USER && process.env.SUDO_USER !== 'root') {
            addCandidate(path.join('/Users', process.env.SUDO_USER, 'Applications', 'Antigravity.app'));
        }
    } else if (process.platform === 'linux') {
        addCandidate(process.env.ANTIGRAVITY_INSTALL_DIR);
        addCandidate(process.env.ANTIGRAVITY_HOME);

        const realHome = resolveRealHome();
        const binDirs = new Set([
            '/usr/local/bin',
            '/usr/bin',
            path.join(realHome, '.local', 'bin'),
            ...(process.env.PATH || '').split(':').filter(Boolean)
        ]);
        for (const binDir of binDirs) {
            for (const binName of ['antigravity', 'Antigravity']) {
                const binPath = path.join(binDir, binName);
                try {
                    if (!fs.existsSync(binPath) || !fs.statSync(binPath).isFile()) continue;
                    const real = fs.realpathSync(binPath);
                    addCandidate(path.dirname(real));
                    addCandidate(path.dirname(path.dirname(real)));
                    for (const d of extractLinuxDirsFromWrapper(real)) {
                        addCandidate(d);
                    }
                } catch (e) {}
            }
        }

        for (const desktopPath of [
            '/usr/share/applications/antigravity.desktop',
            '/usr/local/share/applications/antigravity.desktop',
            path.join(realHome, '.local', 'share', 'applications', 'antigravity.desktop')
        ]) {
            for (const d of extractLinuxDirsFromDesktopFile(desktopPath)) {
                addCandidate(d);
            }
        }

        for (const linuxCandidate of [
            '/opt/antigravity',
            '/opt/Antigravity',
            '/usr/share/antigravity',
            '/usr/share/Antigravity',
            '/usr/lib/antigravity',
            '/usr/lib/Antigravity',
            '/usr/local/lib/antigravity',
            '/usr/local/share/antigravity',
            path.join(realHome, '.local', 'share', 'antigravity'),
            path.join(realHome, '.local', 'share', 'Antigravity'),
            path.join(realHome, '.local', 'opt', 'antigravity'),
            path.join(realHome, 'Applications', 'Antigravity'),
            path.join(realHome, 'antigravity')
        ]) {
            addCandidate(linuxCandidate);
        }
    }

    for (const p of candidates) {
        if (fs.existsSync(p) && hasAntigravityResources(p)) {
            console.log(`[Detecção] Diretório de instalação do Antigravity identificado automaticamente: ${p}`);
            return path.resolve(p);
        }
    }

    console.error("[Erro] Diretório de instalação padrão não encontrado; use --install-dir para informar o caminho manualmente!");
    process.exit(1);
}

function spawnCommandSync(cmd, args) {
    const res = child_process.spawnSync(cmd, args, { encoding: 'utf-8', stdio: 'pipe', env: { ...process.env } });
    if (res.error) {
        return { success: false, stdout: res.stdout || '', stderr: res.error.message };
    }
    return { success: res.status === 0, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function cleanElectronCache() {
    let baseAppSupportDir = "";
    if (process.platform === 'darwin') {
        baseAppSupportDir = path.join(resolveRealHome(), 'Library', 'Application Support');
    } else if (process.platform === 'win32') {
        baseAppSupportDir = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    } else {
        baseAppSupportDir = resolveLinuxConfigBaseDir();
    }

    const cacheDirNames = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnWebGPUCache', 'DawnGraphiteCache']);
    const maxWalkDepth = 4;
    let cleanedCount = 0;

    function walkCacheDirs(dir, depth) {
        if (depth > maxWalkDepth || !fs.existsSync(dir)) return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
            return;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const fullPath = path.join(dir, entry.name);
            if (cacheDirNames.has(entry.name)) {
                try {
                    fs.rmSync(fullPath, { recursive: true, force: true });
                    cleanedCount++;
                } catch (e) {}
            } else if (
                depth < maxWalkDepth &&
                (entry.name === 'Partitions' || entry.name.startsWith('hub-browser-') || entry.name === 'Service Worker' || entry.name === 'CacheStorage')
            ) {
                walkCacheDirs(fullPath, depth + 1);
            }
        }
    }

    const appDirNames = process.platform === 'linux'
        ? ['Antigravity', 'Antigravity IDE', 'antigravity']
        : ['Antigravity', 'Antigravity IDE'];
    for (const appDirName of appDirNames) {
        walkCacheDirs(path.join(baseAppSupportDir, appDirName), 0);
    }

    if (cleanedCount > 0) {
        console.log(`[Cache] ${cleanedCount} ${cleanedCount === 1 ? 'diretório de cache do aplicativo limpo automaticamente' : 'diretórios de cache do aplicativo limpos automaticamente'} para evitar conflito de bytecode entre versões.`);
    }
}

function resolveMacAppBundle(dir) {
    const clean = String(dir || '').replace(/[\\/]+$/, '');
    if (!clean) return null;
    let current = path.resolve(clean);
    for (let i = 0; i < 10; i++) {
        if (current.endsWith('.app') || fs.existsSync(path.join(current, 'Contents', 'MacOS'))) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return null;
}

function isValidMacAppBundle(bundlePath) {
    if (!bundlePath || !fs.existsSync(bundlePath)) return false;
    return fs.existsSync(path.join(bundlePath, 'Contents', 'MacOS')) ||
        fs.existsSync(path.join(bundlePath, 'Contents', 'Info.plist'));
}

function resignAppOnMac(anyPath) {
    if (process.platform !== 'darwin') return true;

    const targetApp = resolveMacAppBundle(anyPath);
    if (!isValidMacAppBundle(targetApp)) {
        console.log(`[Assinatura] O caminho de destino não é um pacote .app completo do macOS; reassinatura ignorada: ${anyPath}`);
        return true;
    }

    const plistPath = path.join(targetApp, 'Contents', 'Info.plist');
    const macAsarPath = path.join(targetApp, 'Contents', 'Resources', 'app.asar');
    if (fs.existsSync(plistPath) && fs.existsSync(macAsarPath)) {
        try {
            const plistContent = fs.readFileSync(plistPath, 'utf-8');
            if (plistContent.includes('ElectronAsarIntegrity')) {
                const asarBuf = fs.readFileSync(macAsarPath);
                if (asarBuf.length < 16) {
                    throw new Error('app.asar tem menos de 16 bytes');
                }
                const headerStrSize = asarBuf.readUInt32LE(12);
                if (16 + headerStrSize > asarBuf.length) {
                    throw new Error('Tamanho do cabeçalho de app.asar fora dos limites');
                }
                const headerHash = crypto.createHash('sha256').update(asarBuf.subarray(16, 16 + headerStrSize)).digest('hex');
                const integrityRegex = /(<key>ElectronAsarIntegrity<\/key>[\s\S]*?<key>Resources\/app\.asar<\/key>\s*<dict>(?:(?!<\/dict>)[\s\S])*?<key>hash<\/key>\s*<string>)[a-fA-F0-9]{64}(<\/string>)/;
                if (!integrityRegex.test(plistContent)) {
                    console.error(`[Erro] Formato válido de ElectronAsarIntegrity não identificado; assinatura cancelada.`);
                    return false;
                }
                const updatedPlist = plistContent.replace(integrityRegex, `$1${headerHash}$2`);
                if (updatedPlist !== plistContent) {
                    fs.writeFileSync(plistPath, updatedPlist, 'utf-8');
                    console.log('[Assinatura] Valor de verificação ElectronAsarIntegrity atualizado no Info.plist do macOS.');
                }
            }
        } catch (e) {
            console.error(`[Erro] Falha ao atualizar verificação no Info.plist do macOS; assinatura cancelada: ${e.message}`);
            return false;
        }
    }

    const xattrRes = spawnCommandSync('xattr', ['-cr', targetApp]);
    if (!xattrRes.success) {
        console.warn(`[Aviso] Falha ao limpar atributos estendidos (xattr): ${xattrRes.stderr || xattrRes.stdout}`);
    }
    console.log(`[Assinatura] Plataforma macOS detectada; aplicando reassinatura local ad-hoc profunda no pacote: ${targetApp} ...`);
    const signRes = spawnCommandSync('codesign', ['--force', '--deep', '--sign', '-', targetApp]);
    if (signRes.success) {
        console.log(`[Assinatura] Reassinatura concluída com sucesso!`);
        return true;
    }
    console.error(`[Erro] Falha na reassinatura; operação cancelada. Detalhes:\n${signRes.stderr}\n${signRes.stdout}`);
    return false;
}

function printMacAppManagementHint() {
    console.error('[Permissão] O macOS bloqueou a gravação no diretório do aplicativo: a proteção "Gerenciamento de Apps" (TCC) do sistema impediu o acesso, e apenas sudo não contorna isso.');
    console.error('[Permissão] Vá em "Ajustes do Sistema -> Privacidade e Segurança -> Gerenciamento de Apps" e ative a permissão para o terminal em uso (Terminal / iTerm2 / Warp / VS Code etc.); se ainda falhar, ative também "Acesso Total ao Disco" para o mesmo aplicativo.');
    console.error('[Permissão] Após autorizar, feche completamente o terminal com Cmd+Q, abra novamente e execute este script de novo.');
}

function collectLinuxForwardEnvVars(keys) {
    const pairs = [];
    for (const k of keys) {
        if (process.env[k]) pairs.push(`${k}=${process.env[k]}`);
    }
    return pairs;
}

const LINUX_GUI_ENV_KEYS = [
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_CONFIG_HOME'
];

function ensureWritePermission(targetDir) {
    if (process.platform === 'win32') {
        const probeFile = path.join(targetDir, `.ag-write-check-${process.pid}.tmp`);
        try {
            fs.writeFileSync(probeFile, '');
            fs.unlinkSync(probeFile);
            return true;
        } catch (err) {
            if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
                console.error("[Permissão] O usuário atual não tem permissão de gravação no diretório de destino; clique com o botão direito e execute o instalador como administrador.");
                return false;
            }
            return true;
        }
    }
    if (process.platform !== 'darwin' && process.platform !== 'linux') return true;
    try {
        fs.accessSync(targetDir, fs.constants.W_OK);
        return true;
    } catch (err) {
        const isPermissionError = err && (err.code === 'EPERM' || err.code === 'EACCES');
        const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
        if (process.platform === 'darwin' && isPermissionError && isRoot) {
            printMacAppManagementHint();
            return false;
        }
        if (process.getuid && process.getuid() !== 0) {
            if (process.platform === 'linux' && !(process.stdin && process.stdin.isTTY)) {
                return false;
            }
            if (process.platform === 'darwin') {
                console.log("[Permissão] Permissão de gravação ausente no diretório do aplicativo no macOS; tentando solicitar privilégios de administrador (sudo)...");
            } else {
                console.log("[Permissão] Permissão de gravação ausente no diretório do aplicativo; tentando solicitar privilégios de administrador (sudo)...");
            }
            const args = process.argv.slice(1);
            const hasBrandArg = args.some(a => a === '--brand-title' || a.startsWith('--brand-title='));
            const forwardArgs = hasBrandArg ? args : [...args, '--brand-title', BRAND_TITLE_MODE];
            const sudoArgs = [];
            if (process.platform === 'linux') {
                const preservedVars = collectLinuxForwardEnvVars(['PATH', ...LINUX_GUI_ENV_KEYS]);
                if (preservedVars.length > 0) {
                    sudoArgs.push('env', ...preservedVars);
                }
            }
            sudoArgs.push(process.execPath, ...forwardArgs);
            const res = child_process.spawnSync('sudo', sudoArgs, {
                stdio: 'inherit'
            });
            if (res.error) {
                return false;
            }
            if (res.status === 0) {
                process.exit(0);
            } else {
                console.error("\n[Erro] Falha na elevação para administrador ou o usuário cancelou a digitação da senha.");
                process.exit(res.status || 1);
            }
        }
        return false;
    }
}

// =========================================================================
// Motor de implantação da tradução do Antigravity 2.0 (empacotamento ASAR nativo em Node.js puro, sem dependências externas)
// =========================================================================
function replaceFileWithRetry(srcPath, destPath, allowKill = false) {
    let lastErr;
    for (let attempt = 0; attempt < 10; attempt++) {
        try {
            fs.renameSync(srcPath, destPath);
            return;
        } catch (err) {
            lastErr = err;
            if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
                if (allowKill && attempt === 2 && process.platform === 'win32') {
                    try { child_process.execSync('taskkill /f /im Antigravity.exe /t >nul 2>nul'); } catch (e) {}
                }
                sleepSync(400);
                continue;
            }
            throw err;
        }
    }
    throw new Error(`Falha ao substituir arquivo (${srcPath} -> ${destPath}): ${lastErr ? lastErr.message : 'erro desconhecido'}`);
}

function install20(resourcesDir, noKill = false) {
    const asarPath = path.join(resourcesDir, "app.asar");
    const bakPath = path.join(resourcesDir, "app.asar.bak");

    if (!fs.existsSync(asarPath)) {
        console.error(`[Erro] app.asar não encontrado no diretório de recursos: ${resourcesDir}`);
        return false;
    }

    let buildDir;
    let retainRecoveryFiles = false;
    try {
        const originalLive = fs.readFileSync(asarPath);
        const isAlreadyLocalized = originalLive.indexOf(Buffer.from(SIGNATURE_START, "utf8")) !== -1;

        if (isAlreadyLocalized && !fs.existsSync(bakPath)) {
            console.error("[Erro] Detectado que o app.asar atual já possui tradução instalada, mas o backup oficial app.asar.bak está ausente! Operação cancelada para evitar salvar um arquivo já traduzido como backup oficial. Restaure o cliente oficial original antes de instalar.");
            return false;
        }

        const refreshBackup = !isAlreadyLocalized;
        const sourcePath = isAlreadyLocalized ? bakPath : asarPath;

        buildDir = fs.mkdtempSync(path.join(resourcesDir, '.antigravity-localize-'));
        const sourceArchive = path.join(buildDir, 'source.asar');
        fs.copyFileSync(sourcePath, sourceArchive);
        const rollbackArchive = path.join(buildDir, 'previous.asar');
        fs.writeFileSync(rollbackArchive, originalLive);
        const candidatePath = path.join(buildDir, 'candidate.asar');

        const translationJs = generateJs();
        const modifierMap = new Map([
            ['dist/preload.js', content => patchPreloadJs(content, translationJs, SIGNATURE_START, SIGNATURE_END)],
            ['dist/utils.js', content => patchUtilsJs(content, SIGNATURE_START, SIGNATURE_END)],
            ['dist/menu.js', content => patchMenuJs(content)],
            ['dist/tray.js', content => patchTrayJs(content)],
            ['dist/loadingOverlay.js', content => patchLoadingOverlayJs(content)],
            ['dist/updater.js', content => patchUpdaterJs(content, process.platform === 'win32' ? { repoRoot: __dirname, nodePath: process.execPath } : null)],
            ...MAIN_PROCESS_PATCH_TARGETS.map(relPath => [relPath, content => patchMainProcessModule(relPath, content)])
        ]);

        console.log(`[Empacotamento] Gerando e validando o pacote candidato de tradução com o motor nativo...`);
        const modifiedFiles = patchAsarArchive(sourceArchive, candidatePath, modifierMap);

        if (!modifiedFiles.has('dist/preload.js')) {
            console.error(`[Erro] dist/preload.js não encontrado dentro de app.asar`);
            return false;
        }

        validateAsarCandidate(sourceArchive, candidatePath, SIGNATURE_START);
        const checkNode = resolveCheckNode();
        if (!checkNode) {
            console.warn(`[Aviso] O Node atual (${process.versions.node}) é antigo e não foi encontrado Node >= 14; validação de sintaxe do pacote candidato ignorada. Recomenda-se atualizar o Node e tentar novamente para validação completa.`);
        }
        for (const [relPath, buf] of modifiedFiles.entries()) {
            const checkFile = path.join(buildDir, path.basename(relPath));
            fs.writeFileSync(checkFile, buf);
            if (!checkNode) continue;
            try {
                child_process.execFileSync(checkNode, ['--check', checkFile], { stdio: 'pipe' });
            } catch (syntaxErr) {
                const detail = syntaxErr.stderr ? String(syntaxErr.stderr).trim() : syntaxErr.message;
                throw new Error(`Falha na verificação de sintaxe (${relPath}): ${detail}`);
            }
        }

        if (!fs.readFileSync(asarPath).equals(originalLive)) {
            throw new Error('O aplicativo foi alterado durante a tradução; tente novamente após a conclusão da atualização');
        }

        const macBundleForPlist = process.platform === 'darwin' ? resolveMacAppBundle(resourcesDir) : null;
        const plistPath = macBundleForPlist ? path.join(macBundleForPlist, 'Contents', 'Info.plist') : null;
        const plistBackup = plistPath && fs.existsSync(plistPath) ? fs.readFileSync(plistPath) : null;

        replaceFileWithRetry(candidatePath, asarPath, !noKill);
        try {
            if (refreshBackup) replaceFileWithRetry(sourceArchive, bakPath, !noKill);
        } catch (error) {
            try {
                replaceFileWithRetry(rollbackArchive, asarPath, !noKill);
            } catch (rollbackError) {
                retainRecoveryFiles = true;
                throw new Error(`Falha ao promover backup e reverter alteração; arquivo original mantido em ${rollbackArchive}: ${rollbackError.message}`);
            }
            throw error;
        }

        if (!(noKill && wasAppRunning)) {
            cleanElectronCache();
        }
        if (buildDir) {
            try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch (e) {}
            buildDir = null;
        }
        if (!resignAppOnMac(resourcesDir)) {
            try {
                fs.writeFileSync(asarPath, originalLive);
                if (plistBackup && plistPath) fs.writeFileSync(plistPath, plistBackup);
                if (refreshBackup && fs.existsSync(bakPath)) fs.unlinkSync(bakPath);
            } catch (rollbackError) {
                throw new Error(`Falha na assinatura do macOS e falha na reversão: ${rollbackError.message}`);
            }
            return false;
        }
        console.log(`[OK] Implantação da tradução do Antigravity 2.0 concluída!`);
        return true;
    } catch (error) {
        console.error(`[Erro] A tradução não foi concluída; o pacote candidato não confirmado não substituirá o cliente: ${error.message}`);
        return false;
    } finally {
        if (buildDir && !retainRecoveryFiles) {
            try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch (error) {
                console.warn(`[Aviso] Diretório temporário mantido: ${buildDir}`);
            }
        }
    }
}

function restore20(resourcesDir, noKill = false) {
    const asarPath = path.join(resourcesDir, "app.asar");
    const bakPath = path.join(resourcesDir, "app.asar.bak");

    if (!fs.existsSync(bakPath)) {
        console.log("[!] Arquivo de backup app.asar.bak não encontrado; a tradução pode não ter sido instalada ou o backup foi removido.");
        return false;
    }

    console.log("[Restauração] Restaurando a partir do arquivo de backup oficial...");
    let restoreDir;
    let retainRestoreFiles = false;
    try {
        restoreDir = fs.mkdtempSync(path.join(resourcesDir, '.antigravity-restore-'));
        const candidate = path.join(restoreDir, 'app.asar');
        const previousBackup = path.join(restoreDir, 'previous.asar');
        if (fs.existsSync(asarPath)) {
            fs.copyFileSync(asarPath, previousBackup);
        }
        const macBundleForPlist = process.platform === 'darwin' ? resolveMacAppBundle(resourcesDir) : null;
        const plistPath = macBundleForPlist ? path.join(macBundleForPlist, 'Contents', 'Info.plist') : null;
        const plistBackup = plistPath && fs.existsSync(plistPath) ? fs.readFileSync(plistPath) : null;

        fs.copyFileSync(bakPath, candidate);
        readAsarLayout(candidate);
        replaceFileWithRetry(candidate, asarPath, !noKill);
        if (!resignAppOnMac(resourcesDir)) {
            try {
                if (fs.existsSync(previousBackup)) replaceFileWithRetry(previousBackup, asarPath, !noKill);
                if (plistBackup && plistPath) fs.writeFileSync(plistPath, plistBackup);
            } catch (rollbackError) {
                retainRestoreFiles = true;
                throw new Error(`Falha na assinatura do macOS durante restauração e falha na reversão; arquivo original mantido em ${previousBackup}: ${rollbackError.message}`);
            }
            return false;
        }
    } catch (e) {
        console.error(`[Erro] Falha ao restaurar backup: ${e.message}`);
        if (process.platform === 'darwin' && (e.code === 'EPERM' || e.code === 'EACCES')) {
            console.error('[Aviso] Gravação restrita no macOS; verifique as permissões de "Gerenciamento de Apps" e "Acesso Total ao Disco" para o aplicativo de terminal.');
        }
        return false;
    } finally {
        if (restoreDir && !retainRestoreFiles) {
            try { fs.rmSync(restoreDir, { recursive: true, force: true }); } catch (_e) {}
        }
    }
    console.log("[OK] Arquivo oficial app.asar restaurado com sucesso!");
    return true;
}

function getPrefsFilePath() {
    const baseDir = process.platform === 'win32'
        ? (process.env.APPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
        : (process.platform === 'linux'
            ? resolveLinuxConfigBaseDir()
            : (process.env.XDG_CONFIG_HOME || path.join(resolveRealHome(), '.config')));
    return path.join(baseDir, 'Antigravity', 'localization-prefs.json');
}

function saveLocalizationPref(installDir, pref) {
    try {
        const prefsPath = getPrefsFilePath();
        let data = {};
        if (fs.existsSync(prefsPath)) {
            const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                data = raw;
            }
        }
        const key = path.resolve(installDir).toLowerCase();
        data[key] = {
            brandTitle: String(pref.brandTitle || 'english'),
            repoRoot: __dirname,
            nodePath: process.execPath,
            updatedAt: new Date().toISOString()
        };
        const prefsDir = path.dirname(prefsPath);
        const dirExisted = fs.existsSync(prefsDir);
        fs.mkdirSync(prefsDir, { recursive: true });
        fs.writeFileSync(prefsPath, JSON.stringify(data, null, 2), 'utf8');
        if (process.platform !== 'win32' && process.getuid && process.getuid() === 0) {
            const sudoInfo = resolveSudoUserInfo();
            if (sudoInfo && sudoInfo.uid !== null && sudoInfo.gid !== null) {
                try {
                    if (!dirExisted) fs.chownSync(prefsDir, sudoInfo.uid, sudoInfo.gid);
                    fs.chownSync(prefsPath, sudoInfo.uid, sudoInfo.gid);
                } catch (e) {}
            }
        }
    } catch (e) {
        console.warn(`[Aviso] Falha ao salvar preferências de tradução: ${e.message}`);
    }
}

function canRestartApp(installDir) {
    if (process.platform === 'win32') {
        return fs.existsSync(path.join(installDir, 'Antigravity.exe'));
    }
    if (process.platform === 'darwin') {
        return isValidMacAppBundle(resolveMacAppBundle(installDir));
    }
    if (process.platform === 'linux') {
        return Boolean(findLinuxExecutable(installDir));
    }
    return false;
}

function resolveBrandTitleChoice(choice) {
    const trimmed = String(choice || '').trim();
    if (trimmed === '2') return 'hidden';
    if (trimmed === '3') return 'translated';
    return 'english';
}

function promptBrandTitleMode({ input = process.stdin, output = process.stdout, log = console.log } = {}) {
    const promptLines = [
        '',
        'Escolha como exibir a marca no canto superior esquerdo:',
        '[1] Manter em inglês: Antigravity (recomendado)',
        '[2] Ocultar nome da marca',
        '[3] Usar nome traduzido do dicionário'
    ];
    const questionText = 'Escolha [1/2/3] (Enter usa 1 por padrão): ';

    for (const line of promptLines) {
        log(line);
    }

    return new Promise((resolve) => {
        const readline = require('readline');
        const rl = readline.createInterface({ input, output });
        let settled = false;
        let aborted = false;
        const finish = (answer) => {
            if (settled) return;
            settled = true;
            rl.close();
            resolve(resolveBrandTitleChoice(answer));
        };
        rl.on('SIGINT', () => {
            aborted = true;
            settled = true;
            rl.close();
            process.exit(130);
        });
        rl.on('close', () => {
            if (!aborted) finish('1');
        });
        rl.question(questionText, finish);
    });
}

function checkSupportedNodeVersion() {
    var parts = String((typeof process !== 'undefined' && process.versions && process.versions.node) || '0.0.0').split('.');
    var major = parseInt(parts[0], 10) || 0;
    if (major < 16) {
        console.error('[Erro] Versão do Node.js muito antiga (' + process.versions.node + '), incompatível com a sintaxe moderna do Antigravity 2.x ou com o motor de instalação. Instale o Node.js 18 LTS ou superior e verifique se o PATH prioriza o node mais recente.');
        return false;
    }
    if (major < 18) {
        console.warn('[Aviso] Versão do Node.js detectada: ' + process.versions.node + ' (recomenda-se 18 LTS ou superior para compatibilidade total).');
    }
    return true;
}

// ==========================================
// Ponto de entrada
// ==========================================
async function main() {
    if (typeof require === 'function' && typeof module !== 'undefined' && require.main !== module) {
        return;
    }
    if (!process.argv.includes('--huifu') && !checkSupportedNodeVersion()) {
        process.exit(1);
    }
    let huifu = false;
    let manualDir = "";
    let noKill = false;
    let interactive = false;

    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--huifu') {
            huifu = true;
        } else if (args[i] === '--interactive') {
            interactive = true;
        } else if (args[i] === '--install-dir') {
            if (i + 1 >= args.length || !args[i + 1] || args[i + 1].startsWith('--')) {
                console.error('[Erro] --install-dir exige um caminho válido!');
                process.exit(1);
            }
            manualDir = args[i + 1];
            i++;
        } else if (args[i].startsWith('--install-dir=')) {
            manualDir = args[i].slice('--install-dir='.length);
            if (!manualDir) {
                console.error('[Erro] O caminho de --install-dir= não pode ficar vazio!');
                process.exit(1);
            }
        } else if (args[i] === '--no-kill') {
            noKill = true;
        } else if (args[i] === '--brand-title') {
            if (i + 1 >= args.length || !args[i + 1] || args[i + 1].startsWith('--')) {
                console.error('[Erro] --brand-title exige um valor válido (aceitos: english / hidden / translated)!');
                process.exit(1);
            }
            i++;
        } else if (args[i].startsWith('--brand-title=')) {
            if (!args[i].slice('--brand-title='.length)) {
                console.error('[Erro] O valor de --brand-title= não pode ficar vazio!');
                process.exit(1);
            }
        }
    }

    const hasExplicitBrandTitle = args.some(a => a === '--brand-title' || a.startsWith('--brand-title='));
    if (interactive && !huifu && !hasExplicitBrandTitle) {
        BRAND_TITLE_MODE = await promptBrandTitleMode();
    }
    if (interactive && !huifu) {
        console.log('\n[1/2] Aplicando tradução...');
    }

    // 1. Detectar diretório de instalação
    const installDir = detectInstallationDir(manualDir);

    // 2. Verificar se o cliente está em execução e encerrá-lo para liberar o bloqueio de arquivo, conforme parâmetros
    wasAppRunning = checkIfAppIsRunning(installDir);
    if (noKill) {
        console.log("[Ignorado] Parâmetro --no-kill detectado; encerramento do processo Antigravity ignorado.");
    } else if (wasAppRunning) {
        closeAntigravityProcesses(installDir);
    }

    // 3. Localizar o diretório resources
    let resourcesDir = "";
    if (fs.existsSync(path.join(installDir, "resources"))) {
        resourcesDir = path.join(installDir, "resources");
    } else if (fs.existsSync(path.join(installDir, "Contents", "Resources"))) {
        resourcesDir = path.join(installDir, "Contents", "Resources");
    } else if (installDir.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase().endsWith("/resources")) {
        resourcesDir = installDir;
    } else {
        if (fs.existsSync(path.join(installDir, "app.asar"))) {
            resourcesDir = installDir;
        } else {
            resourcesDir = path.join(installDir, "resources");
        }
    }

    if (!fs.existsSync(resourcesDir)) {
        console.error(`[Erro] Não foi possível localizar um diretório de recursos válido: ${resourcesDir}`);
        process.exit(1);
    }

    if (!ensureWritePermission(resourcesDir)) {
        console.error("[Erro] Diretório de destino sem permissão de gravação; tradução cancelada.");
        process.exit(1);
    }

    // 4. Executar instalação ou restauração
    let success = false;

    if (huifu) {
        console.log("====== Desinstalando tradução e restaurando o original oficial ======");
        success = restore20(resourcesDir, noKill);
    } else {
        console.log("====== Instalando tradução pt-BR do Antigravity ======");
        success = install20(resourcesDir, noKill);
        if (success) {
            saveLocalizationPref(installDir, {
                brandTitle: BRAND_TITLE_MODE
            });
        }
    }

    // 5. Se a verificação passar e o cliente estava aberto antes, reiniciá-lo automaticamente (apenas quando o destino for um pacote/executável válido)
    const macAppBundle = process.platform === 'darwin' ? resolveMacAppBundle(installDir) : null;
    if (success && wasAppRunning && !noKill && canRestartApp(installDir)) {
        console.log("\n[Iniciar] O cliente Antigravity estava aberto antes da instalação; reiniciando...");
        try {
            if (process.platform === 'win32') {
                const exePath = path.join(installDir, 'Antigravity.exe');
                const child = child_process.spawn(exePath, [], {
                    detached: true,
                    stdio: 'ignore',
                    cwd: installDir
                });
                child.unref();
                console.log("[Iniciar] Cliente iniciado com sucesso!");
            } else if (process.platform === 'darwin') {
                const openRes = (process.env.SUDO_USER && process.env.SUDO_USER !== 'root')
                    ? spawnCommandSync('sudo', ['-u', process.env.SUDO_USER, 'open', macAppBundle])
                    : spawnCommandSync('open', [macAppBundle]);
                if (openRes.success) {
                    console.log("[Iniciar] Cliente iniciado com sucesso!");
                } else {
                    console.warn(`[Aviso] Falha ao iniciar cliente: ${openRes.stderr || openRes.stdout}`);
                }
            } else if (process.platform === 'linux') {
                if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
                    const launcher = findLinuxLauncher(installDir) || findLinuxExecutable(installDir);
                    if (launcher) {
                        const sudoInfo = resolveSudoUserInfo();
                        let child;
                        if (process.getuid && process.getuid() === 0 && sudoInfo) {
                            const userEnv = [];
                            if (sudoInfo.home) userEnv.push(`HOME=${sudoInfo.home}`);
                            userEnv.push(...collectLinuxForwardEnvVars(LINUX_GUI_ENV_KEYS));
                            child = child_process.spawn('sudo', ['-u', sudoInfo.user, 'env', ...userEnv, launcher], {
                                detached: true,
                                stdio: 'ignore'
                            });
                        } else {
                            child = child_process.spawn(launcher, [], {
                                detached: true,
                                stdio: 'ignore'
                            });
                        }
                        child.unref();
                        console.log("[Iniciar] Cliente iniciado com sucesso!");
                    }
                }
            }
        } catch (e) {
            console.warn(`[Aviso] Falha ao iniciar cliente: ${e.message}`);
        }
    }

    if (!success) {
        if (interactive && !huifu) {
            console.log('\n[ERRO] Falha na aplicação; verifique as mensagens de erro acima.');
        }
        process.exit(1);
    }
    if (interactive && !huifu) {
        console.log('\n[2/2] Aplicação concluída!\n\nAviso: a tradução foi instalada com sucesso.\n\nA janela será fechada automaticamente em 5 segundos...');
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        generateJs,
        ensureWritePermission,
        resignAppOnMac,
        resolveMacAppBundle,
        isValidMacAppBundle,
        canRestartApp,
        resolveBrandTitleChoice,
        promptBrandTitleMode,
        checkSupportedNodeVersion,
        compareNodeVersions,
        resolveCheckNode,
        resolveRealHome,
        resolveLinuxConfigBaseDir,
        resolveLinuxAppRoot,
        findLinuxExecutable,
        findLinuxLauncher,
        findLinuxAppPids,
        extractLinuxDirsFromWrapper,
        extractLinuxDirsFromDesktopFile,
        detectInstallationDir,
        cleanElectronCache
    };
}

main();
