/**
 * check_for_updates.js - Detector leve de atualizações do Antigravity e do marketplace
 *
 * Uso:
 *   node scripts/check_for_updates.js [--json]
 *
 * Códigos de saída:
 *   0  = up_to_date (nenhuma atualização pendente)
 *   10 = update_available (nova versão, novas strings, novos plugins/MCP ou tag pendente)
 *   1  = error (ex.: Antigravity fechado / language_server indisponível)
 */

const path = require('path');
const childProcess = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function parseScanUiOutput(stdout = '', exitCode = 0, stderr = '') {
    const text = String(stdout || '');
    const errText = String(stderr || '');

    if (exitCode !== 0 && !text.includes('Extração concluída!')) {
        const errLine = errText.trim().split(/\r?\n/).find(Boolean)
            || text.trim().split(/\r?\n/).find(Boolean)
            || `dev_tool.js scan-ui falhou com código ${exitCode}`;
        return {
            ok: false,
            error: errLine,
            baselineVersion: null,
            currentVersion: 'unknown',
            baselineCount: 0,
            currentCount: 0,
            uiAdded: 0,
            uiRemoved: 0,
            uiUntranslated: 0
        };
    }

    let baselineVersion = null;
    let currentVersion = 'unknown';
    let baselineCount = 0;
    let currentCount = 0;

    const verPairMatch = text.match(/Versão de referência:\s*v?([^\s(]+)\s*\((\d+)\)\s*\|\s*Versão atual:\s*v?([^\s(]+)\s*\((\d+)\)/i);
    if (verPairMatch) {
        baselineVersion = verPairMatch[1];
        baselineCount = Number.parseInt(verPairMatch[2], 10) || 0;
        currentVersion = verPairMatch[3];
        currentCount = Number.parseInt(verPairMatch[4], 10) || 0;
    } else {
        const extractVerMatch = text.match(/\/main\.js\s*\(v([^)]+)\)/i);
        if (extractVerMatch) {
            currentVersion = extractVerMatch[1];
        }
        const totalMatch = text.match(/Extração concluída!\s*(\d+)\s+strings?\s+de interface/i);
        if (totalMatch) {
            currentCount = Number.parseInt(totalMatch[1], 10) || 0;
        }
    }

    let uiAdded = 0;
    let uiRemoved = 0;
    const diffMatch = text.match(/\[\+\]\s*Adicionadas:\s*(\d+)\s*\|\s*\[-\]\s*Removidas:\s*(\d+)/i);
    if (diffMatch) {
        uiAdded = Number.parseInt(diffMatch[1], 10) || 0;
        uiRemoved = Number.parseInt(diffMatch[2], 10) || 0;
    }

    let uiUntranslated = 0;
    const untransMatch = text.match(/\[!\]\s*(\d+)\s+novas?\s+strings?\s+sem tradução encontradas?/i);
    if (untransMatch) {
        uiUntranslated = Number.parseInt(untransMatch[1], 10) || 0;
    }

    return {
        ok: exitCode === 0,
        error: exitCode === 0 ? null : (errText.trim() || `scan-ui retornou código ${exitCode}`),
        baselineVersion,
        currentVersion,
        baselineCount,
        currentCount,
        uiAdded,
        uiRemoved,
        uiUntranslated
    };
}

function parseScanMarketplaceOutput(stdout = '', exitCode = 0, stderr = '') {
    const text = String(stdout || '');
    const errText = String(stderr || '');

    if (exitCode !== 0 && !text.includes('Varredura concluída')) {
        const errLine = errText.trim().split(/\r?\n/).find(Boolean)
            || text.trim().split(/\r?\n/).find(Boolean)
            || `dev_tool.js scan-marketplace falhou com código ${exitCode}`;
        return {
            ok: false,
            error: errLine,
            marketplaceTotal: 0,
            marketplaceBaseline: 0,
            marketplaceAdded: 0,
            marketplaceChanged: 0,
            marketplaceRemoved: 0,
            marketplaceUntranslated: 0
        };
    }

    let marketplaceTotal = 0;
    let marketplaceBaseline = 0;

    const countsMatch = text.match(/Itens atuais:\s*(\d+)\s*\|\s*Na base de referência:\s*(\d+)/i);
    if (countsMatch) {
        marketplaceTotal = Number.parseInt(countsMatch[1], 10) || 0;
        marketplaceBaseline = Number.parseInt(countsMatch[2], 10) || 0;
    } else {
        const scanMatch = text.match(/(\d+)\s+itens?\s+de plugin\/MCP/i);
        if (scanMatch) {
            marketplaceTotal = Number.parseInt(scanMatch[1], 10) || 0;
        }
    }

    let marketplaceAdded = 0;
    let marketplaceChanged = 0;
    let marketplaceRemoved = 0;
    const diffMatch = text.match(/\[\+\]\s*Adicionados:\s*(\d+)\s*\|\s*\[~\]\s*Descrição alterada:\s*(\d+)\s*\|\s*\[-\]\s*Removidos:\s*(\d+)/i);
    if (diffMatch) {
        marketplaceAdded = Number.parseInt(diffMatch[1], 10) || 0;
        marketplaceChanged = Number.parseInt(diffMatch[2], 10) || 0;
        marketplaceRemoved = Number.parseInt(diffMatch[3], 10) || 0;
    }

    let marketplaceUntranslated = 0;
    const untransMatch = text.match(/\[!\]\s*(\d+)\s+descriç(?:ão|ões)\s+de\s+plugins?\/MCP\s+ainda sem tradução/i);
    if (untransMatch) {
        marketplaceUntranslated = Number.parseInt(untransMatch[1], 10) || 0;
    }

    return {
        ok: exitCode === 0,
        error: exitCode === 0 ? null : (errText.trim() || `scan-marketplace retornou código ${exitCode}`),
        marketplaceTotal,
        marketplaceBaseline,
        marketplaceAdded,
        marketplaceChanged,
        marketplaceRemoved,
        marketplaceUntranslated
    };
}

function computeRecommendedTag(currentVersion, existingTags = [], _versionChanged = false) {
    const clean = String(currentVersion || '').trim().replace(/^v/i, '');
    if (!clean || clean === 'unknown') return null;

    const tagSet = new Set(Array.isArray(existingTags) ? existingTags.map(t => String(t).trim()) : []);
    const baseTag = `v${clean}`;
    if (!tagSet.has(baseTag)) {
        return baseTag;
    }

    let rev = 2;
    while (tagSet.has(`${baseTag}-r${rev}`)) {
        rev += 1;
    }
    return `${baseTag}-r${rev}`;
}

function evaluateUpdateStatus({ ui, marketplace, existingTags = [], workingTreeClean = true }) {
    if (!ui || ui.ok === false) {
        return {
            status: 'error',
            exitCode: 1,
            reasons: [ui && ui.error ? ui.error : 'Falha ao consultar strings da interface do Antigravity.'],
            recommendedTag: null,
            workingTreeClean: Boolean(workingTreeClean),
            versionChanged: false,
            baselineVersion: ui ? ui.baselineVersion : null,
            currentVersion: ui ? ui.currentVersion : 'unknown',
            uiAdded: 0,
            uiRemoved: 0,
            uiUntranslated: 0,
            marketplaceTotal: marketplace ? (marketplace.marketplaceTotal || 0) : 0,
            marketplaceBaseline: marketplace ? (marketplace.marketplaceBaseline || 0) : 0,
            marketplaceAdded: marketplace ? (marketplace.marketplaceAdded || 0) : 0,
            marketplaceChanged: marketplace ? (marketplace.marketplaceChanged || 0) : 0,
            marketplaceRemoved: marketplace ? (marketplace.marketplaceRemoved || 0) : 0,
            marketplaceUntranslated: marketplace ? (marketplace.marketplaceUntranslated || 0) : 0
        };
    }

    if (marketplace && marketplace.ok === false) {
        return {
            status: 'error',
            exitCode: 1,
            reasons: [marketplace.error || 'Falha ao consultar cache do marketplace de plugins/MCP.'],
            recommendedTag: null,
            workingTreeClean: Boolean(workingTreeClean),
            versionChanged: false,
            baselineVersion: ui.baselineVersion || null,
            currentVersion: ui.currentVersion || 'unknown',
            uiAdded: ui.uiAdded || 0,
            uiRemoved: ui.uiRemoved || 0,
            uiUntranslated: ui.uiUntranslated || 0,
            marketplaceTotal: 0,
            marketplaceBaseline: 0,
            marketplaceAdded: 0,
            marketplaceChanged: 0,
            marketplaceRemoved: 0,
            marketplaceUntranslated: 0
        };
    }

    const mp = marketplace || {
        marketplaceTotal: 0,
        marketplaceBaseline: 0,
        marketplaceAdded: 0,
        marketplaceChanged: 0,
        marketplaceRemoved: 0,
        marketplaceUntranslated: 0
    };

    const currentVersion = String(ui.currentVersion || 'unknown').replace(/^v/i, '');
    const baselineVersion = ui.baselineVersion ? String(ui.baselineVersion).replace(/^v/i, '') : null;
    const versionChanged = Boolean(currentVersion !== 'unknown' && baselineVersion && currentVersion !== baselineVersion);

    const tagSet = new Set(Array.isArray(existingTags) ? existingTags.map(t => String(t).trim()) : []);
    const tagExists = currentVersion !== 'unknown' && tagSet.has(`v${currentVersion}`);

    const reasons = [];
    if (versionChanged) {
        reasons.push(`Nova versão do Antigravity detectada: v${currentVersion} (referência atual: v${baselineVersion})`);
    }
    if ((ui.uiUntranslated || 0) > 0) {
        reasons.push(`${ui.uiUntranslated} ${ui.uiUntranslated === 1 ? 'nova string de interface sem tradução' : 'novas strings de interface sem tradução'}`);
    }
    if ((mp.marketplaceUntranslated || 0) > 0 || (mp.marketplaceAdded || 0) > 0 || (mp.marketplaceChanged || 0) > 0) {
        reasons.push(
            `Marketplace alterado (+${mp.marketplaceAdded || 0} novos, ~${mp.marketplaceChanged || 0} modificados, ${mp.marketplaceUntranslated || 0} sem tradução)`
        );
    }
    if (currentVersion !== 'unknown' && !tagExists) {
        reasons.push(`Tag v${currentVersion} ainda não publicada no repositório`);
    }

    const hasUpdate = reasons.length > 0;
    const recommendedTag = hasUpdate
        ? computeRecommendedTag(currentVersion, existingTags, versionChanged)
        : (tagExists ? `v${currentVersion}` : null);

    return {
        status: hasUpdate ? 'update_available' : 'up_to_date',
        exitCode: hasUpdate ? 10 : 0,
        reasons,
        recommendedTag,
        workingTreeClean: Boolean(workingTreeClean),
        versionChanged,
        baselineVersion,
        currentVersion,
        uiAdded: ui.uiAdded || 0,
        uiRemoved: ui.uiRemoved || 0,
        uiUntranslated: ui.uiUntranslated || 0,
        marketplaceTotal: mp.marketplaceTotal || 0,
        marketplaceBaseline: mp.marketplaceBaseline || 0,
        marketplaceAdded: mp.marketplaceAdded || 0,
        marketplaceChanged: mp.marketplaceChanged || 0,
        marketplaceRemoved: mp.marketplaceRemoved || 0,
        marketplaceUntranslated: mp.marketplaceUntranslated || 0
    };
}

function defaultExec(cmd, args, cwd) {
    const res = childProcess.spawnSync(cmd, args, {
        cwd,
        encoding: 'utf8',
        windowsHide: true
    });
    return {
        status: typeof res.status === 'number' ? res.status : 1,
        stdout: res.stdout || '',
        stderr: res.stderr || (res.error ? res.error.message : '')
    };
}

function runCheck(argv = process.argv.slice(2), deps = {}) {
    if (argv.includes('--help') || argv.includes('-h')) {
        console.log('Detector de atualizações do Antigravity pt-BR (check_for_updates.js)');
        console.log('Uso: node scripts/check_for_updates.js [--json]');
        console.log('Códigos de saída: 0 = atualizado | 10 = atualização disponível | 1 = erro');
        return 0;
    }

    const jsonOnly = argv.includes('--json');
    const execFn = deps.execFn || defaultExec;
    const cwd = deps.cwd || ROOT;
    const devToolPath = path.join(cwd, 'scripts', 'dev_tool.js');

    const uiRes = execFn(process.execPath, [devToolPath, 'scan-ui'], cwd);
    const ui = parseScanUiOutput(uiRes.stdout, uiRes.status, uiRes.stderr);

    const mpRes = execFn(process.execPath, [devToolPath, 'scan-marketplace'], cwd);
    const marketplace = parseScanMarketplaceOutput(mpRes.stdout, mpRes.status, mpRes.stderr);

    const tagsRes = execFn('git', ['tag', '--list', 'v*'], cwd);
    const existingTags = tagsRes.status === 0
        ? tagsRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        : [];

    const statusRes = execFn('git', ['status', '--porcelain'], cwd);
    const workingTreeClean = statusRes.status === 0 ? statusRes.stdout.trim().length === 0 : false;

    const result = evaluateUpdateStatus({
        ui,
        marketplace,
        existingTags,
        workingTreeClean
    });

    if (jsonOnly) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        if (result.status === 'up_to_date') {
            console.log(`[OK] Tradução atualizada para Antigravity v${result.currentVersion} (${result.marketplaceTotal} itens de marketplace).`);
        } else if (result.status === 'update_available') {
            console.log(`[!] Atualização detectada (tag sugerida: ${result.recommendedTag}):`);
            for (const reason of result.reasons) {
                console.log(`    - ${reason}`);
            }
        } else {
            console.error(`[ERRO] ${result.reasons.join('; ')}`);
        }
        console.log(JSON.stringify(result, null, 2));
    }

    return result.exitCode;
}

if (require.main === module) {
    process.exitCode = runCheck();
}

module.exports = {
    parseScanUiOutput,
    parseScanMarketplaceOutput,
    computeRecommendedTag,
    evaluateUpdateStatus,
    runCheck
};
