const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseScanUiOutput,
    parseScanMarketplaceOutput,
    computeRecommendedTag,
    evaluateUpdateStatus,
    runCheck
} = require('../scripts/check_for_updates');

test('parseScanUiOutput reconhece cenário atualizado v2.38.0 sem pendências', () => {
    const sample = [
        '[*] Extraindo todas as strings de interface e dicas de https://127.0.0.1:48762/main.js (v2.38.0)...',
        '[OK] Extração concluída! 3080 strings de interface e dicas encontradas.',
        '',
        '------------------ Comparação incremental de versão (UI Diff) ------------------',
        'Versão de referência: v2.38.0 (3080) | Versão atual: v2.38.0 (3080)',
        '[OK] Totalmente igual à versão de referência; nenhuma mudança de strings de interface detectada!',
        '',
        '------------------ Cobertura de tradução das novas strings ------------------',
        '[OK] Perfeito! Todas as novas strings de interface e dicas já estão cobertas pelos dicionários pt-BR!'
    ].join('\n');

    const parsed = parseScanUiOutput(sample, 0, '');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.baselineVersion, '2.38.0');
    assert.equal(parsed.currentVersion, '2.38.0');
    assert.equal(parsed.baselineCount, 3080);
    assert.equal(parsed.currentCount, 3080);
    assert.equal(parsed.uiAdded, 0);
    assert.equal(parsed.uiRemoved, 0);
    assert.equal(parsed.uiUntranslated, 0);
});

test('parseScanUiOutput extrai nova versão e contagem de strings sem tradução', () => {
    const sample = [
        '[*] Extraindo todas as strings de interface e dicas de https://127.0.0.1:48762/main.js (v2.39.0)...',
        '[OK] Extração concluída! 3122 strings de interface e dicas encontradas.',
        'Versão de referência: v2.38.0 (3080) | Versão atual: v2.39.0 (3122)',
        '[+] Adicionadas: 45 | [-] Removidas: 3',
        '[!] 38 novas strings sem tradução encontradas:'
    ].join('\n');

    const parsed = parseScanUiOutput(sample, 0, '');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.baselineVersion, '2.38.0');
    assert.equal(parsed.currentVersion, '2.39.0');
    assert.equal(parsed.uiAdded, 45);
    assert.equal(parsed.uiRemoved, 3);
    assert.equal(parsed.uiUntranslated, 38);
});

test('parseScanMarketplaceOutput trata catálogo atualizado e catálogo com 1 item pendente', () => {
    const upToDate = [
        '[OK] Varredura concluída no cache local (C:\\cache): 2 mercados, 118 itens de plugin/MCP.',
        'Itens atuais: 118 | Na base de referência: 118',
        '[OK] Totalmente alinhado com o arquivo de referência; nenhuma adição, remoção ou mudança de descrição encontrada!',
        '[OK] Perfeito! Todas as 118 descrições de plugins/MCP já constam nos dicionários pt-BR!'
    ].join('\n');

    const parsedOk = parseScanMarketplaceOutput(upToDate, 0, '');
    assert.equal(parsedOk.ok, true);
    assert.equal(parsedOk.marketplaceTotal, 118);
    assert.equal(parsedOk.marketplaceBaseline, 118);
    assert.equal(parsedOk.marketplaceAdded, 0);
    assert.equal(parsedOk.marketplaceUntranslated, 0);

    const updated = [
        '[OK] Varredura concluída no cache local (C:\\cache): 2 mercados, 119 itens de plugin/MCP.',
        'Itens atuais: 119 | Na base de referência: 118',
        '[+] Adicionados: 1 | [~] Descrição alterada: 0 | [-] Removidos: 0',
        '[!] 1 descrição de plugin/MCP ainda sem tradução no dicionário:'
    ].join('\n');

    const parsedNew = parseScanMarketplaceOutput(updated, 0, '');
    assert.equal(parsedNew.ok, true);
    assert.equal(parsedNew.marketplaceTotal, 119);
    assert.equal(parsedNew.marketplaceBaseline, 118);
    assert.equal(parsedNew.marketplaceAdded, 1);
    assert.equal(parsedNew.marketplaceChanged, 0);
    assert.equal(parsedNew.marketplaceRemoved, 0);
    assert.equal(parsedNew.marketplaceUntranslated, 1);
});

test('evaluateUpdateStatus retorna up_to_date (exit 0) quando versão, strings, marketplace e tag batem', () => {
    const res = evaluateUpdateStatus({
        ui: {
            ok: true,
            baselineVersion: '2.38.0',
            currentVersion: '2.38.0',
            uiAdded: 0,
            uiRemoved: 0,
            uiUntranslated: 0
        },
        marketplace: {
            ok: true,
            marketplaceTotal: 118,
            marketplaceBaseline: 118,
            marketplaceAdded: 0,
            marketplaceChanged: 0,
            marketplaceRemoved: 0,
            marketplaceUntranslated: 0
        },
        existingTags: ['v2.37.0', 'v2.38.0'],
        workingTreeClean: true
    });

    assert.equal(res.status, 'up_to_date');
    assert.equal(res.exitCode, 0);
    assert.equal(res.reasons.length, 0);
    assert.equal(res.recommendedTag, 'v2.38.0');
    assert.equal(res.versionChanged, false);
});

test('evaluateUpdateStatus retorna update_available (exit 10) e tag v2.39.0 em nova versão', () => {
    const res = evaluateUpdateStatus({
        ui: {
            ok: true,
            baselineVersion: '2.38.0',
            currentVersion: '2.39.0',
            uiAdded: 45,
            uiRemoved: 3,
            uiUntranslated: 38
        },
        marketplace: {
            ok: true,
            marketplaceTotal: 118,
            marketplaceBaseline: 118,
            marketplaceAdded: 0,
            marketplaceChanged: 0,
            marketplaceRemoved: 0,
            marketplaceUntranslated: 0
        },
        existingTags: ['v2.37.0', 'v2.38.0'],
        workingTreeClean: true
    });

    assert.equal(res.status, 'update_available');
    assert.equal(res.exitCode, 10);
    assert.equal(res.versionChanged, true);
    assert.equal(res.recommendedTag, 'v2.39.0');
    assert.ok(res.reasons.some(r => r.includes('v2.39.0')));
});

test('evaluateUpdateStatus incrementa sufixo -r2 e -r3 quando só o marketplace muda na mesma versão', () => {
    const mpChanged = {
        ok: true,
        marketplaceTotal: 119,
        marketplaceBaseline: 118,
        marketplaceAdded: 1,
        marketplaceChanged: 0,
        marketplaceRemoved: 0,
        marketplaceUntranslated: 1
    };
    const sameUi = {
        ok: true,
        baselineVersion: '2.38.0',
        currentVersion: '2.38.0',
        uiAdded: 0,
        uiRemoved: 0,
        uiUntranslated: 0
    };

    const r2 = evaluateUpdateStatus({
        ui: sameUi,
        marketplace: mpChanged,
        existingTags: ['v2.37.0', 'v2.38.0'],
        workingTreeClean: true
    });
    assert.equal(r2.status, 'update_available');
    assert.equal(r2.exitCode, 10);
    assert.equal(r2.recommendedTag, 'v2.38.0-r2');

    const r3 = evaluateUpdateStatus({
        ui: sameUi,
        marketplace: mpChanged,
        existingTags: ['v2.37.0', 'v2.38.0', 'v2.38.0-r2'],
        workingTreeClean: true
    });
    assert.equal(r3.recommendedTag, 'v2.38.0-r3');
    assert.equal(computeRecommendedTag('2.38.0', ['v2.38.0', 'v2.38.0-r2'], false), 'v2.38.0-r3');
});

test('evaluateUpdateStatus retorna error (exit 1) quando scan-ui falha', () => {
    const uiErr = parseScanUiOutput('', 1, '[!] Processo language_server.exe em execução não detectado. Abra o Antigravity primeiro!');
    const res = evaluateUpdateStatus({
        ui: uiErr,
        marketplace: { ok: true, marketplaceTotal: 118, marketplaceBaseline: 118 },
        existingTags: ['v2.38.0'],
        workingTreeClean: true
    });

    assert.equal(res.status, 'error');
    assert.equal(res.exitCode, 1);
    assert.equal(res.recommendedTag, null);
    assert.ok(res.reasons[0].includes('language_server.exe'));
});

test('runCheck integra chamadas simuladas com exitCode correto', () => {
    const fakeExec = (_cmd, args) => {
        if (args.includes('scan-ui')) {
            return {
                status: 0,
                stdout: 'Versão de referência: v2.38.0 (3080) | Versão atual: v2.38.0 (3080)\n[OK] Perfeito!',
                stderr: ''
            };
        }
        if (args.includes('scan-marketplace')) {
            return {
                status: 0,
                stdout: 'Itens atuais: 118 | Na base de referência: 118\n[OK] Perfeito!',
                stderr: ''
            };
        }
        if (args[0] === 'tag') {
            return { status: 0, stdout: 'v2.37.0\nv2.38.0\n', stderr: '' };
        }
        if (args[0] === 'status') {
            return { status: 0, stdout: '', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'unexpected' };
    };

    const origLog = console.log;
    let captured = '';
    console.log = msg => { captured += `${msg}\n`; };
    try {
        const code = runCheck(['--json'], { execFn: fakeExec, cwd: process.cwd() });
        assert.equal(code, 0);
        const json = JSON.parse(captured);
        assert.equal(json.status, 'up_to_date');
        assert.equal(json.recommendedTag, 'v2.38.0');
    } finally {
        console.log = origLog;
    }
});
