/**
 * Antigravity Reverse-Engineering & Diagnostics Dev Tool
 * Conjunto unificado de ferramentas de diagnóstico e inspeção
 *
 * Uso:
 *   node scripts/dev_tool.js port                                  # Exibe PID e portas do processo language_server ativo
 *   node scripts/dev_tool.js search <keyword>                      # Pesquisa palavra-chave no main.js em execução
 *   node scripts/dev_tool.js slice <pos> [len]                     # Exibe trecho do main.js em execução na posição indicada
 *   node scripts/dev_tool.js scan-marketplace [--update-baseline]  # Varre o cache local do mercado de plugins/MCP e compara com a base e os dicionários
 *   node scripts/dev_tool.js scan-ui [--update-baseline]           # Varre strings da interface e dicas, comparando com a base e os dicionários
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const child_process = require('child_process');

function getLanguageServerCandidates() {
    const candidates = [];
    try {
        if (process.platform === 'win32') {
            const out = child_process.execSync(
                'powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name=\'language_server.exe\'\\" | Select-Object ProcessId, CommandLine | ConvertTo-Json"',
                { encoding: 'utf-8', stdio: 'pipe', timeout: 5000 }
            );
            if (!out || !out.trim()) return candidates;
            let procs = JSON.parse(out.trim());
            if (!Array.isArray(procs)) procs = [procs];

            for (const proc of procs) {
                const pid = Number(proc && proc.ProcessId);
                if (!Number.isInteger(pid) || pid <= 0) continue;
                const cmd = typeof proc.CommandLine === 'string' ? proc.CommandLine : '';
                let ports = [];
                try {
                    const netOut = child_process.execSync(
                        `powershell -NoProfile -Command "Get-NetTCPConnection -OwningProcess ${pid} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort"`,
                        { encoding: 'utf-8', stdio: 'pipe', timeout: 5000 }
                    );
                    ports = netOut.trim().split(/\r?\n/).map(p => parseInt(p.trim(), 10)).filter(p => Number.isInteger(p) && p > 0);
                } catch (portErr) {
                    console.warn(`[!] Falha ao consultar portas de escuta do processo ${pid}: ${portErr.message}`);
                }
                candidates.push({ pid, ports, cmd });
            }
        } else {
            const psOut = child_process.execSync('ps -ww -ax -o pid=,command=', { encoding: 'utf-8', stdio: 'pipe', timeout: 5000 });
            const lines = psOut.split(/\r?\n/).filter(l => l.includes('language_server') && (l.includes('--https_server_port') || l.includes('--override_ide_name antigravity')));
            for (const line of lines) {
                const m = line.trim().match(/^(\d+)\s+(.+)$/);
                if (!m) continue;
                const pid = parseInt(m[1], 10);
                if (!Number.isInteger(pid) || pid <= 0) continue;
                const cmd = m[2];
                const ports = [];
                try {
                    const lsofOut = child_process.execSync(`lsof -nP -iTCP -sTCP:LISTEN -a -p ${pid}`, { encoding: 'utf-8', stdio: 'pipe', timeout: 5000 });
                    for (const pm of lsofOut.matchAll(/:(\d+)\s+\(LISTEN\)/g)) {
                        const portNum = parseInt(pm[1], 10);
                        if (Number.isInteger(portNum) && portNum > 0 && !ports.includes(portNum)) ports.push(portNum);
                    }
                } catch (portErr) {
                    let fallbackOk = false;
                    if (process.platform === 'linux') {
                        try {
                            const ssOut = child_process.execSync('ss -H -ltnp', { encoding: 'utf-8', stdio: 'pipe', timeout: 5000 });
                            const pidToken = `pid=${pid},`;
                            const pidTokenEnd = `pid=${pid})`;
                            for (const ssLine of ssOut.split(/\r?\n/)) {
                                if (!ssLine.includes(pidToken) && !ssLine.includes(pidTokenEnd)) continue;
                                const cols = ssLine.trim().split(/\s+/);
                                const localAddr = cols[3] || '';
                                const portMatch = localAddr.match(/:(\d+)$/);
                                if (portMatch) {
                                    const portNum = parseInt(portMatch[1], 10);
                                    if (Number.isInteger(portNum) && portNum > 0 && !ports.includes(portNum)) ports.push(portNum);
                                }
                            }
                            fallbackOk = true;
                        } catch (_ssErr) {}
                    }
                    if (!fallbackOk) {
                        console.warn(`[!] Falha ao consultar portas de escuta do processo ${pid}: ${portErr.message}`);
                    }
                }
                candidates.push({ pid, ports, cmd });
            }
        }
    } catch (e) {
        console.warn(`[!] Falha ao listar processos language_server: ${e.message}`);
    }
    return candidates;
}

async function findWebEndpoint(ports) {
    for (const port of ports) {
        for (const [protocol, client] of [['https', https], ['http', http]]) {
            const options = protocol === 'https'
                ? { rejectUnauthorized: false, timeout: 1500 }
                : { timeout: 1500 };
            const ok = await new Promise(resolve => {
                const req = client.get(`${protocol}://127.0.0.1:${port}/main.js`, options, res => {
                    res.on('error', () => resolve(false));
                    res.resume();
                    resolve(res.statusCode === 200);
                });
                req.on('error', () => resolve(false));
                req.on('timeout', () => { req.destroy(); resolve(false); });
            });
            if (ok) return { port, protocol };
        }
    }
    return null;
}

async function findActiveLanguageServer() {
    const candidates = getLanguageServerCandidates();
    if (candidates.length === 0) return null;
    for (const info of candidates) {
        const endpoint = await findWebEndpoint(info.ports);
        if (endpoint) {
            return {
                info,
                httpsPort: endpoint.port,
                protocol: endpoint.protocol,
                baseUrl: `${endpoint.protocol}://127.0.0.1:${endpoint.port}`
            };
        }
    }
    return { info: candidates[0], httpsPort: null, protocol: null, baseUrl: null };
}

function fetchUrl(url, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
        const isHttps = String(url).startsWith('https:');
        const client = isHttps ? https : http;
        const options = isHttps
            ? { rejectUnauthorized: false, timeout: timeoutMs }
            : { timeout: timeoutMs };
        const req = client.get(url, options, res => {
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode} (${url})`));
            }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('error', reject);
            res.on('aborted', () => reject(new Error(`Resposta interrompida (${url})`)));
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
        });
        req.on('timeout', () => req.destroy(new Error(`Tempo limite excedido (${timeoutMs}ms): ${url}`)));
        req.on('error', reject);
    });
}

async function requireActiveServer() {
    const active = await findActiveLanguageServer();
    if (!active) {
        console.error('[!] Processo language_server.exe em execução não detectado. Abra o Antigravity primeiro!');
        process.exitCode = 1;
        return null;
    }
    if (!active.httpsPort || !active.baseUrl) {
        console.error('[!] Não foi possível detectar a porta Web (HTTP/HTTPS) do language_server.');
        process.exitCode = 1;
        return null;
    }
    return active;
}

function loadDictNormalizedKeys(dictsDir, { lowercase = false, strict = false } = {}) {
    const keySet = new Set();
    const lowerSet = new Set();
    let hasError = false;
    if (!fs.existsSync(dictsDir)) return { exists: false, keySet, lowerSet, hasError };

    for (const f of fs.readdirSync(dictsDir).filter(x => x.endsWith('.json'))) {
        try {
            const data = JSON.parse(fs.readFileSync(path.join(dictsDir, f), 'utf8'));
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                throw new Error('A raiz do dicionário deve ser um objeto JSON');
            }
            for (const k of Object.keys(data)) {
                const nk = normalizeUiText(k);
                keySet.add(nk);
                if (lowercase) lowerSet.add(nk.toLowerCase());
            }
        } catch (e) {
            console.warn(`[!] Falha ao ler dicionário ${f}: ${e.message}`);
            hasError = true;
            if (strict) throw e;
        }
    }
    return { exists: true, keySet, lowerSet, hasError };
}

async function cmdPort() {
    const active = await findActiveLanguageServer();
    if (!active) {
        console.error('[!] Nenhum processo language_server.exe em execução encontrado.');
        process.exitCode = 1;
        return;
    }
    const { info, baseUrl } = active;
    console.log(`[+] language_server.exe detectado (PID: ${info.pid})`);
    console.log(`[+] Portas em escuta: ${info.ports.join(', ')}`);

    if (baseUrl) {
        console.log(`[+] Porta Web/SPA ativa: ${baseUrl}`);
    } else {
        console.log('[-] Não foi possível conectar a nenhuma porta Web (HTTP/HTTPS)');
        process.exitCode = 1;
    }
}

async function cmdSearch(keyword, contextLen = 300) {
    if (!keyword) {
        console.error('Uso: node scripts/dev_tool.js search <keyword> [contextLen]');
        process.exitCode = 1;
        return;
    }
    const clen = Number(contextLen);
    if (!Number.isInteger(clen) || clen < 0) {
        console.error(`Uso: contextLen deve ser um inteiro não negativo (recebido: ${contextLen})`);
        process.exitCode = 1;
        return;
    }
    const active = await requireActiveServer();
    if (!active) return;
    const { baseUrl } = active;

    console.log(`[*] Baixando e pesquisando "${keyword}" em ${baseUrl}/main.js...`);
    const js = await fetchUrl(`${baseUrl}/main.js`);
    console.log(`[*] Tamanho de main.js: ${(js.length / 1024 / 1024).toFixed(2)} MB`);

    let matchCount = 0;
    let idx = 0;
    while ((idx = js.indexOf(keyword, idx)) !== -1) {
        matchCount++;
        console.log(`\n=================== Ocorrência #${matchCount} (posição: ${idx}) ===================`);
        const start = Math.max(0, idx - clen);
        const end = Math.min(js.length, idx + keyword.length + clen);
        console.log(js.slice(start, end));
        idx += keyword.length;
    }

    console.log(`\n[*] Pesquisa concluída: ${matchCount} ${matchCount === 1 ? 'ocorrência encontrada' : 'ocorrências encontradas'}.`);
}

async function cmdSlice(startPos, length = 500) {
    const start = Number(startPos);
    const len = Number(length);
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(len) || len <= 0) {
        console.error('Uso: node scripts/dev_tool.js slice <startPos>=0 [length>0]');
        process.exitCode = 1;
        return;
    }
    const active = await requireActiveServer();
    if (!active) return;

    const js = await fetchUrl(`${active.baseUrl}/main.js`);
    console.log(js.slice(start, start + len));
}

function getMarketplaceCacheRoot() {
    return path.join(os.homedir(), '.gemini', 'antigravity', 'cache', 'marketplaces');
}

async function cmdScanMarketplace(args = []) {
    const updateBaseline = args.includes('--update-baseline');
    const mpRoot = getMarketplaceCacheRoot();
    if (!fs.existsSync(mpRoot)) {
        console.error(`[!] Diretório de cache local do mercado de plugins não encontrado: ${mpRoot} (abra o Antigravity e acesse o mercado de plugins ao menos uma vez)`);
        process.exitCode = 1;
        return;
    }

    const entries = [];
    const marketplaces = fs.readdirSync(mpRoot, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort();

    for (const mpName of marketplaces) {
        const jsonPath = path.join(mpRoot, mpName, 'marketplace.json');
        if (!fs.existsSync(jsonPath)) continue;
        const catalog = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const plugins = Array.isArray(catalog.plugins) ? catalog.plugins : [];
        for (const p of plugins) {
            if (!p || !p.name) continue;
            entries.push({
                id: `${mpName}/${p.name}`,
                marketplace: mpName,
                name: p.name,
                displayName: p.displayName || p.name,
                version: p.version || '',
                description: normalizeUiText(p.description || '')
            });
        }
    }

    entries.sort((a, b) => a.id.localeCompare(b.id));
    if (entries.length === 0) {
        console.error(`[!] Nenhum item de plugin encontrado no cache local de mercado: ${mpRoot}`);
        process.exitCode = 1;
        return;
    }

    console.log(`[OK] Varredura concluída no cache local (${mpRoot}): ${marketplaces.length} ${marketplaces.length === 1 ? 'mercado' : 'mercados'}, ${entries.length} ${entries.length === 1 ? 'item de plugin/MCP' : 'itens de plugin/MCP'}.`);

    const baselinePath = path.join(__dirname, 'marketplace_catalog_baseline.json');
    let baselineReadFailed = false;
    let added = [];
    let removed = [];
    let changed = [];

    if (fs.existsSync(baselinePath)) {
        try {
            const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
            if (!Array.isArray(baseline)) {
                throw new Error('marketplace_catalog_baseline.json deve ser um array JSON');
            }
            const baseMap = new Map(baseline.map(b => [b.id, b]));
            const curMap = new Map(entries.map(e => [e.id, e]));

            added = entries.filter(e => !baseMap.has(e.id));
            removed = baseline.filter(b => !curMap.has(b.id));
            changed = entries.filter(e => {
                const prev = baseMap.get(e.id);
                return prev && normalizeUiText(prev.description || '') !== e.description;
            });

            console.log('\n------------------ Comparação incremental do mercado de plugins/MCP ------------------');
            console.log(`Itens atuais: ${entries.length} | Na base de referência: ${baseline.length}`);
            if (added.length === 0 && removed.length === 0 && changed.length === 0) {
                console.log('[OK] Totalmente alinhado com o arquivo de referência; nenhuma adição, remoção ou mudança de descrição encontrada!');
            } else {
                console.log(`[+] Adicionados: ${added.length} | [~] Descrição alterada: ${changed.length} | [-] Removidos: ${removed.length}`);
                for (const item of added.slice(0, 30)) console.log(`    + [${item.id}] ${item.displayName}`);
                for (const item of changed.slice(0, 30)) console.log(`    ~ [${item.id}] ${item.displayName}`);
                for (const item of removed.slice(0, 30)) console.log(`    - [${item.id}] ${item.displayName}`);
            }
        } catch (e) {
            baselineReadFailed = true;
            console.warn('[!] Falha ao ler/comparar arquivo de referência do mercado:', e.message);
            process.exitCode = 1;
        }
    } else {
        console.log('\n[i] Arquivo de referência do mercado ainda não criado (scripts/marketplace_catalog_baseline.json).');
    }

    const dictsDir = path.join(__dirname, '..', 'dicts');
    const dictResult = loadDictNormalizedKeys(dictsDir);
    if (dictResult.hasError) {
        process.exitCode = 1;
    }

    let untranslated = [];
    if (dictResult.exists) {
        untranslated = entries.filter(e => e.description && !dictResult.keySet.has(e.description));
        console.log('\n------------------ Cobertura de tradução de plugins/MCP nos dicionários ------------------');
        if (untranslated.length === 0) {
            console.log(`[OK] Perfeito! Todas as ${entries.length} descrições de plugins/MCP já constam nos dicionários pt-BR!`);
        } else {
            console.log(`[!] ${untranslated.length} ${untranslated.length === 1 ? 'descrição de plugin/MCP ainda sem tradução no dicionário' : 'descrições de plugins/MCP ainda sem tradução nos dicionários'}:`);
            for (const m of untranslated.slice(0, 40)) {
                console.log(`    * [${m.id}] ${m.displayName}: ${m.description}`);
            }
            if (untranslated.length > 40) {
                console.log(`    ... e mais ${untranslated.length - 40} itens`);
            }
        }
    }

    if (added.length > 0 || changed.length > 0 || removed.length > 0 || untranslated.length > 0) {
        const scratchDir = path.join(__dirname, '..', 'scratch');
        fs.mkdirSync(scratchDir, { recursive: true });
        const diffOutPath = path.join(scratchDir, 'marketplace_catalog_diff.json');
        fs.writeFileSync(diffOutPath, JSON.stringify({
            updatedAt: new Date().toISOString().slice(0, 10),
            total: entries.length,
            added,
            changed,
            removed,
            untranslated
        }, null, 2), 'utf8');
        console.log(`[OK] Diferenças e pendências do mercado salvas em: ${diffOutPath}`);
    }

    if (updateBaseline) {
        if (baselineReadFailed || dictResult.hasError) {
            throw new Error('Erro detectado ao ler a base ou os dicionários; --update-baseline cancelado para evitar corromper a referência');
        }
        fs.writeFileSync(baselinePath, JSON.stringify(entries, null, 2), 'utf8');
        console.log(`\n[OK] ${entries.length} itens de plugins/MCP gravados no arquivo de referência: ${baselinePath}`);
    } else {
        console.log('\nDica: após concluir a tradução, adicione --update-baseline para salvar esta lista como nova referência.');
    }
}

function normalizeUiText(text) {
    if (!text) return '';
    return text.replace(/\s+/g, ' ')
               .trim()
               .replace(/[‘’]/g, "'")
               .replace(/[“”]/g, '"')
               .replace(/…/g, '...');
}

function isNaturalUiString(s) {
    if (!s || typeof s !== 'string') return false;
    const t = s.trim();
    if (t.length < 2 || t.length > 600) return false;
    if (!/^[A-Z0-9\[]/.test(t)) return false;
    if (!/[a-zA-Z]{2,}/.test(t)) return false;
    if (/^M[\s\d.-]/.test(t)) return false;
    if (/^(https?:|file:|mailto:|data:|chrome:|antigravity:|vscode:|ws:|wss:|go\/|b\/)/i.test(t)) return false;
    if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(t)) return false;
    if (!t.includes(' ')) {
        if (!/^[A-Z][a-z]{2,20}[.…!?:]?$/.test(t)) return false;
    } else {
        const withoutPlaceholders = t.replace(/\{\d+\}/g, 'X');
        if (/[{}[\]<>$\\|=+;`~^]/.test(withoutPlaceholders) && !/^\[(Dev Mode|Beta|Experimental)\]/i.test(t)) return false;
        if (/\b(function|return|const|var|let|import|export|typeof|undefined|null|true|false|Promise|Error|Object|Array|String|Number)\b/.test(withoutPlaceholders)) return false;
        if (/\b(flex|items-center|justify-|bg-|text-|border-|px-|py-|mt-|mb-|w-|h-|rounded|hidden|block|inline|relative|absolute|shrink-0|truncate|select-none|cursor-pointer|outline-none)\b/.test(withoutPlaceholders)) return false;
        const words = withoutPlaceholders.split(/\s+/);
        if (words.some(w => w.length > 40)) return false;
    }
    return true;
}

function normalizeTemplateLiteral(raw) {
    let out = '';
    let idx = 0;
    let slot = 0;
    while (idx < raw.length) {
        if (raw[idx] === '\\' && idx + 1 < raw.length) {
            out += raw.slice(idx, idx + 2);
            idx += 2;
            continue;
        }
        if (raw[idx] === '$' && raw[idx + 1] === '{') {
            let depth = 1;
            let j = idx + 2;
            while (j < raw.length && depth > 0) {
                if (raw[j] === '\\') { j += 2; continue; }
                if (raw[j] === '"' || raw[j] === "'" || raw[j] === '`') {
                    const q = raw[j++];
                    while (j < raw.length && raw[j] !== q) {
                        if (raw[j] === '\\') j += 2;
                        else j++;
                    }
                } else if (raw[j] === '{') {
                    depth++;
                } else if (raw[j] === '}') {
                    depth--;
                }
                j++;
            }
            if (depth !== 0) return null;
            out += `{${slot++}}`;
            idx = j;
            continue;
        }
        out += raw[idx++];
    }
    return out;
}

function extractUiStringsFromBundle(js) {
    const extracted = new Map();
    const addCandidate = (raw, category) => {
        if (!raw) return;
        let s = raw
            .replace(/\\n/g, ' ')
            .replace(/\\"/g, '"')
            .replace(/\\'/g, "'")
            .replace(/\\u2026/g, '...')
            .replace(/\\u2014/g, '—')
            .replace(/\\u2013/g, '–')
            .trim();
        s = normalizeUiText(s);
        if (!isNaturalUiString(s)) return;
        if (!extracted.has(s)) extracted.set(s, new Set());
        extracted.get(s).add(category);
    };

    const propRegex = /(?:(?:"(aria-label|data-tooltip-content)")|\b(label|sublabel|title|placeholder|description|shortDescription|tooltip|tooltipText|tooltipContent|ariaLabel|emptyMessage|emptyText|errorMessage|helperText|confirmText|cancelText|buttonText|heading|subheading|subtitle|header|content|message|detail))\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
    let m;
    while ((m = propRegex.exec(js)) !== null) {
        const prop = m[1] || m[2];
        const val = m[3] !== undefined ? m[3] : m[4];
        addCandidate(val, `prop:${prop}`);
    }

    const condPropRegex = /(?:(?:"(aria-label|data-tooltip-content)")|\b(label|sublabel|title|placeholder|description|shortDescription|tooltip|tooltipText|tooltipContent|ariaLabel|heading|subheading|subtitle|header|content|message|detail))\s*:\s*[^,?{}]+?\?\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
    while ((m = condPropRegex.exec(js)) !== null) {
        const prop = m[1] || m[2];
        addCandidate(m[3] ?? m[4], `condProp:${prop}`);
        addCandidate(m[5] ?? m[6], `condProp:${prop}`);
    }

    const ternaryRegex = /(?:return|\b[a-zA-Z0-9_$]+\s*=)\s*[^;{}()]+?\?\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
    while ((m = ternaryRegex.exec(js)) !== null) {
        addCandidate(m[1] ?? m[2], 'ternary');
        addCandidate(m[3] ?? m[4], 'ternary');
    }

    const ceRegex = /createElement\(\s*(?:[A-Za-z0-9_$.]+|"[a-z0-9-]+")\s*,\s*(?:null|void 0|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|[A-Za-z0-9_$.]+)\s*,([\s\S]{1,400}?)\)/g;
    while ((m = ceRegex.exec(js)) !== null) {
        const childrenChunk = m[1];
        const strMatches = childrenChunk.matchAll(/(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g);
        for (const sm of strMatches) {
            const idxInChunk = sm.index;
            const before = childrenChunk.slice(Math.max(0, idxInChunk - 25), idxInChunk);
            if (/(?:className|name|variant|size|id|key|type|role|href|target|rel|place|to|mode|style|stroke|fill|d|viewBox|data-[a-z-]+)\s*:\s*$/.test(before)) {
                continue;
            }
            addCandidate(sm[1] ?? sm[2], 'jsx:child');
        }
    }

    // 4. Filho string direto de createElement (evita truncamento por parênteses como "(invoked with /browser)")
    const directCeRegex = /createElement\(\s*(?:[A-Za-z0-9_$.]+|"[a-z0-9-]+")\s*,\s*(?:null|void 0|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|[A-Za-z0-9_$.]+)\s*,\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
    while ((m = directCeRegex.exec(js)) !== null) {
        addCandidate(m[1] ?? m[2], 'jsx:child');
    }

    // 5. Atributo condicional com string em apenas um ramo (ex.: description: cond ? "str" : createElement(...))
    const condPropSingleRegex = /(?:(?:"(aria-label|data-tooltip-content)")|\b(label|sublabel|title|placeholder|description|shortDescription|tooltip|tooltipText|tooltipContent|ariaLabel|heading|subheading|subtitle|header|content|message|detail))\s*:\s*[^,?{}]+?\?\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
    while ((m = condPropSingleRegex.exec(js)) !== null) {
        const prop = m[1] || m[2];
        addCandidate(m[3] ?? m[4], `condProp:${prop}`);
    }

    // 6. Template literals com crase (atributos e filhos diretos de createElement)
    const templatePropRegex = /(?:(?:"(aria-label|data-tooltip-content)")|\b(label|sublabel|title|placeholder|description|shortDescription|tooltip|tooltipText|tooltipContent|ariaLabel|emptyMessage|emptyText|errorMessage|helperText|confirmText|cancelText|buttonText|heading|subheading|subtitle|header|content|message|detail))\s*:\s*`((?:[^`\\]|\\.)*)`/g;
    while ((m = templatePropRegex.exec(js)) !== null) {
        const tpl = normalizeTemplateLiteral(m[3]);
        if (tpl && tpl.length <= 600 && !tpl.trimStart().startsWith('<')) {
            addCandidate(tpl, `tplProp:${m[1] || m[2]}`);
        }
    }

    const templateCeRegex = /createElement\(\s*(?:[A-Za-z0-9_$.]+|"[a-z0-9-]+")\s*,\s*(?:null|void 0|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|[A-Za-z0-9_$.]+)\s*,\s*`((?:[^`\\]|\\.)*)`/g;
    while ((m = templateCeRegex.exec(js)) !== null) {
        const tpl = normalizeTemplateLiteral(m[1]);
        if (tpl && tpl.length <= 600 && !tpl.trimStart().startsWith('<')) {
            addCandidate(tpl, 'tpl:jsx');
        }
    }

    return extracted;
}

async function cmdScanUi(args = []) {
    const active = await requireActiveServer();
    if (!active) return;
    const { baseUrl } = active;
    const updateBaseline = args.includes('--update-baseline');

    let appVersion = 'unknown';
    try {
        const indexHtml = await fetchUrl(`${baseUrl}/`);
        const verMatch = indexHtml.match(/"appVersion"\s*:\s*"([^"]+)"/);
        if (verMatch) appVersion = verMatch[1];
    } catch (e) {
        console.warn(`[!] Falha ao obter a versão do cliente: ${e.message}`);
    }

    console.log(`[*] Extraindo todas as strings de interface e dicas de ${baseUrl}/main.js (v${appVersion})...`);
    const js = await fetchUrl(`${baseUrl}/main.js`);
    const extracted = extractUiStringsFromBundle(js);

    const allStrings = [...extracted.keys()].sort();
    console.log(`[OK] Extração concluída! ${allStrings.length} ${allStrings.length === 1 ? 'string de interface e dica encontrada' : 'strings de interface e dicas encontradas'}.`);

    // Carrega os dicionários pt-BR atuais
    const dictsDir = path.join(__dirname, '..', 'dicts');
    const dictResult = loadDictNormalizedKeys(dictsDir, { lowercase: true });
    if (dictResult.hasError) {
        process.exitCode = 1;
    }
    const dictSet = dictResult.keySet;
    const dictLowerSet = dictResult.lowerSet;

    // Compara com o arquivo de referência (scripts/ui_strings_baseline.json)
    const baselinePath = path.join(__dirname, 'ui_strings_baseline.json');
    let addedStrings = allStrings;
    let baselineReadFailed = false;
    if (fs.existsSync(baselinePath)) {
        try {
            const baselineData = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
            if (!baselineData || typeof baselineData !== 'object') {
                throw new Error('ui_strings_baseline.json resultou em valor vazio ou não objeto');
            }
            const baseList = Array.isArray(baselineData) ? baselineData : (Array.isArray(baselineData.strings) ? baselineData.strings : null);
            if (!baseList) {
                throw new Error('ui_strings_baseline.json não possui o array strings');
            }
            const baseSet = new Set(baseList);
            const curSet = new Set(allStrings);

            addedStrings = allStrings.filter(s => !baseSet.has(s));
            const removedStrings = baseList.filter(s => !curSet.has(s));

            console.log('\n------------------ Comparação incremental de versão (UI Diff) ------------------');
            console.log(`Versão de referência: v${baselineData.version || 'desconhecida'} (${baseList.length}) | Versão atual: v${appVersion} (${allStrings.length})`);
            if (addedStrings.length === 0 && removedStrings.length === 0) {
                console.log('[OK] Totalmente igual à versão de referência; nenhuma mudança de strings de interface detectada!');
            } else {
                console.log(`[+] Adicionadas: ${addedStrings.length} | [-] Removidas: ${removedStrings.length}`);
            }
        } catch (e) {
            baselineReadFailed = true;
            console.warn('[!] Falha ao ler arquivo de referência da UI:', e.message);
            process.exitCode = 1;
        }
    } else {
        console.log('\n[i] Arquivo de referência de strings da UI ainda não criado (scripts/ui_strings_baseline.json).');
    }

    // Verifica quantas das novas strings ainda não estão traduzidas
    const untranslatedNew = addedStrings
        .filter(s => !dictSet.has(s) && !dictLowerSet.has(s.toLowerCase()))
        .map(s => ({ str: s, cats: [...(extracted.get(s) || [])].join(',') }));

    console.log('\n------------------ Cobertura de tradução das novas strings ------------------');
    if (untranslatedNew.length === 0) {
        console.log('[OK] Perfeito! Todas as novas strings de interface e dicas já estão cobertas pelos dicionários pt-BR!');
    } else {
        console.log(`[!] ${untranslatedNew.length} ${untranslatedNew.length === 1 ? 'nova string sem tradução encontrada' : 'novas strings sem tradução encontradas'}:`);
        for (const item of untranslatedNew.slice(0, 40)) {
            console.log(`    * [${item.cats}] ${item.str}`);
        }
        if (untranslatedNew.length > 40) {
            console.log(`    ... e mais ${untranslatedNew.length - 40} (lista completa salva em scratch/untranslated_ui_diff.json)`);
        }
        const scratchDir = path.join(__dirname, '..', 'scratch');
        fs.mkdirSync(scratchDir, { recursive: true });
        const diffOutPath = path.join(scratchDir, 'untranslated_ui_diff.json');
        fs.writeFileSync(diffOutPath, JSON.stringify(untranslatedNew, null, 2), 'utf8');
        console.log(`[OK] Lista incremental de pendentes salva em: ${diffOutPath}`);
    }

    if (updateBaseline) {
        if (baselineReadFailed || dictResult.hasError) {
            throw new Error('Erro detectado ao ler a base ou os dicionários; --update-baseline cancelado para evitar corromper a referência');
        }
        const payload = {
            version: appVersion,
            updatedAt: new Date().toISOString().slice(0, 10),
            count: allStrings.length,
            strings: allStrings
        };
        fs.writeFileSync(baselinePath, JSON.stringify(payload, null, 2), 'utf8');
        console.log(`\n[OK] ${allStrings.length} strings de UI da v${appVersion} gravadas no arquivo de referência: ${baselinePath}`);
    } else {
        console.log('\nDica: após concluir a tradução, adicione --update-baseline para salvar esta versão como nova referência.');
    }
}

async function main() {
    const [,, command, ...args] = process.argv;
    switch (command) {
        case 'port':
            await cmdPort();
            break;
        case 'search':
            await cmdSearch(args[0], args[1]);
            break;
        case 'slice':
            await cmdSlice(args[0], args[1]);
            break;
        case 'scan-marketplace':
            await cmdScanMarketplace(args);
            break;
        case 'scan-ui':
            await cmdScanUi(args);
            break;
        default:
            console.log('Conjunto de ferramentas de engenharia reversa e diagnóstico do Antigravity (dev_tool.js)');
            console.log('Comandos disponíveis:');
            console.log('  node scripts/dev_tool.js port                                  - Exibe PID e portas do language_server');
            console.log('  node scripts/dev_tool.js search <keyword>                      - Pesquisa palavra-chave no main.js em execução');
            console.log('  node scripts/dev_tool.js slice <pos> [len]                     - Exibe trecho do main.js na posição indicada');
            console.log('  node scripts/dev_tool.js scan-marketplace [--update-baseline]  - Varre o cache local do mercado de plugins/MCP e compara com base e dicionários');
            console.log('  node scripts/dev_tool.js scan-ui [--update-baseline]           - Varre strings da interface e compara com base e dicionários');
            break;
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error('[Erro]', err.message);
        process.exitCode = 1;
    });
}

module.exports = {
    normalizeUiText,
    isNaturalUiString,
    extractUiStringsFromBundle
};
